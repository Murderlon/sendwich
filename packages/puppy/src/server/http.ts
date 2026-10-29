import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";

import type { TokenPayload, UploadTarget } from "#protocol";
import {
  actionParam,
  completeAction,
  errorPolicy,
  routeParam,
  tokenHeader,
} from "#protocol";

import { readCapped } from "./content.js";
import { logRedacted, puppyError } from "./edge.js";
import type { PuppyError } from "./errors.js";
import type { HookError, UploadFailure } from "./failures.js";
import {
  BadRequest,
  OriginRejected,
  TokenRejected,
  Unroutable,
  WrongTransport,
} from "./failures.js";
import {
  completeDirect,
  grantOf,
  hookArgs,
  respond,
  upload,
} from "./receipts.js";
import type { CoreRoute, CoreRouter } from "./route.js";
import { authorizeBatch } from "./route.js";
import { mountOf, serveEffect } from "./serve.js";
import type { CoreServices, Hmac } from "./services.js";
import { invokeUser } from "./services.js";
import type { Grant } from "./tickets.js";
import { openToken } from "./tickets.js";

type Action =
  | { readonly kind: "config"; readonly head: boolean }
  | { readonly kind: "preflight" }
  | { readonly kind: "authorize"; readonly route: CoreRoute }
  | { readonly kind: "upload"; readonly route: CoreRoute }
  | { readonly kind: "complete"; readonly route: CoreRoute }
  | {
      readonly kind: "reject";
      readonly status: 404 | 405;
      readonly reason: string;
    };

const methods = "GET, HEAD, POST, PUT, OPTIONS";

const routeList = (router: CoreRouter): string =>
  [...router.routes.keys()].join(", ");

const classify = (router: CoreRouter, request: Request): Action => {
  const query = [...new URL(request.url).searchParams];

  switch (request.method) {
    case "GET":
    case "HEAD": {
      return query.length === 0
        ? { head: request.method === "HEAD", kind: "config" }
        : {
            kind: "reject",
            reason: `A GET to the upload endpoint takes no query. Fetch the route config from the endpoint itself.`,
            status: 404,
          };
    }

    case "OPTIONS": {
      return { kind: "preflight" };
    }

    case "POST":
    case "PUT": {
      const params = new Map(query);
      const route = router.routes.get(params.get(routeParam) ?? "");

      const completing =
        request.method === "POST" &&
        query.length === 2 &&
        params.get(actionParam) === completeAction;

      if (
        route === undefined ||
        params.size !== query.length ||
        (query.length !== 1 && !completing)
      ) {
        return {
          kind: "reject",
          reason:
            request.method === "POST"
              ? `A POST to the upload endpoint takes ?${routeParam}=<name> with a route name to authorize files, or ?${routeParam}=<name>&${actionParam}=${completeAction} to complete a direct upload. Routes: ${routeList(router)}.`
              : `A PUT to the upload endpoint takes exactly ?${routeParam}=<name> with a route name. Routes: ${routeList(router)}.`,
          status: 404,
        };
      }

      if (completing) {
        return { kind: "complete", route };
      }

      return request.method === "POST"
        ? { kind: "authorize", route }
        : { kind: "upload", route };
    }

    default: {
      return {
        kind: "reject",
        reason: `The upload endpoint does not take ${request.method} requests. Send ${methods}.`,
        status: 405,
      };
    }
  }
};

const noStore = { "cache-control": "no-store" };

const checkOrigin = (
  router: CoreRouter,
  request: Request,
  required: boolean
): Effect.Effect<void, OriginRejected> => {
  const origin = request.headers.get("origin");

  if (origin === null) {
    return required ? Effect.fail(new OriginRejected({ origin })) : Effect.void;
  }

  return origin === new URL(request.url).origin ||
    router.puppy.corsOrigins.has(origin)
    ? Effect.void
    : Effect.fail(new OriginRejected({ origin }));
};

const configResponse = (
  router: CoreRouter,
  request: Request,
  head: boolean
) => {
  const headers = {
    "cache-control": "no-cache",
    "content-type": "application/json",
    etag: router.configTag,
  };

  const fresh = (request.headers.get("if-none-match") ?? "")
    .split(",")
    .some((tag) => tag.trim().replace(/^W\//u, "") === router.configTag);

  if (fresh) {
    return new Response(null, { headers, status: 304 });
  }

  return new Response(head ? null : router.configBody, {
    headers,
    status: 200,
  });
};

const preflight = (router: CoreRouter, request: Request) =>
  checkOrigin(router, request, true).pipe(
    Effect.as(
      new Response(null, {
        headers: {
          "access-control-allow-headers": `content-type, ${tokenHeader}`,
          "access-control-allow-methods": "GET, HEAD, POST, PUT",
          "access-control-max-age": "600",
        },
        status: 204,
      })
    )
  );

const reportError = (
  route: CoreRoute,
  owner: Grant,
  cause: Cause.Cause<UploadFailure>
): Effect.Effect<void> =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.void
    : Option.match(route.definition.onError, {
        onNone: () => Effect.void,
        onSome: (hook) =>
          invokeUser("onError", hook, {
            ...hookArgs(owner, owner.file, null),
            error: puppyError(cause),
          }).pipe(Effect.ignore),
      });

const tokenOf = (
  router: CoreRouter,
  route: CoreRoute,
  request: Request
): Effect.Effect<TokenPayload, TokenRejected, Hmac> =>
  Effect.gen(function* openRequestToken() {
    const token = request.headers.get(tokenHeader);
    const invalid = new TokenRejected({ reason: "invalid" });

    if (token === null) {
      return yield* invalid;
    }

    const payload = yield* openToken(router, token);

    if (payload.route !== route.name) {
      return yield* invalid;
    }

    return payload;
  });

const ownerFor = (
  payload: TokenPayload,
  kind: UploadTarget["kind"]
): Effect.Effect<Grant, WrongTransport> =>
  payload.target === kind
    ? Effect.succeed(grantOf(payload))
    : Effect.fail(new WrongTransport({ target: payload.target }));

const uploadAction = (
  router: CoreRouter,
  route: CoreRoute,
  request: Request
): Effect.Effect<Response, UploadFailure, CoreServices> =>
  Effect.gen(function* uploadRequest() {
    yield* checkOrigin(router, request, false);

    const payload = yield* tokenOf(router, route, request);
    const owner = yield* ownerFor(payload, "handler");

    const completed = yield* upload(route, owner, request).pipe(
      Effect.flatMap((done) => respond(router, route, owner, done)),
      Effect.tapCause((cause) => reportError(route, owner, cause))
    );

    return Response.json(completed, { headers: noStore, status: 200 });
  });

const emptyBody = (request: Request): Effect.Effect<void, BadRequest> =>
  readCapped(request.body, 0, {
    tooLarge: new BadRequest({
      field: undefined,
      reason: `The complete request takes no body. POST ?${routeParam}=<name>&${actionParam}=${completeAction} with the token header and an empty body.`,
    }),
    unreadable: new BadRequest({
      field: undefined,
      reason: "The complete request body could not be read. Send it again.",
    }),
  }).pipe(Effect.asVoid);

const completeUpload = (
  router: CoreRouter,
  route: CoreRoute,
  request: Request
): Effect.Effect<Response, UploadFailure, CoreServices> =>
  Effect.gen(function* completeRequest() {
    yield* checkOrigin(router, request, true);

    const payload = yield* tokenOf(router, route, request);
    const owner = yield* ownerFor(payload, "direct");

    yield* emptyBody(request);

    const completed = yield* completeDirect(route, owner, request).pipe(
      Effect.flatMap((done) => respond(router, route, owner, done)),
      Effect.tapCause((cause) => reportError(route, owner, cause))
    );

    return Response.json(completed, { headers: noStore, status: 200 });
  });

const dispatch = (
  router: CoreRouter,
  request: Request,
  context: Effect.Effect<unknown, HookError>
): Effect.Effect<Response, UploadFailure, CoreServices> => {
  const action = classify(router, request);

  return Match.value(action).pipe(
    Match.discriminatorsExhaustive("kind")({
      authorize: ({ route }) =>
        checkOrigin(router, request, true).pipe(
          Effect.andThen(authorizeBatch(router, route, request, context)),
          Effect.map((authorized) =>
            Response.json(authorized, { headers: noStore, status: 200 })
          )
        ),
      complete: ({ route }) => completeUpload(router, route, request),
      config: ({ head }) =>
        Effect.succeed(configResponse(router, request, head)),
      preflight: () => preflight(router, request),
      reject: ({ reason, status }) =>
        Effect.fail(new Unroutable({ reason, status })),
      upload: ({ route }) => uploadAction(router, route, request),
    })
  );
};

const errorBody = (error: PuppyError, retryable: boolean) => ({
  code: error.code,
  message: error.message,
  retryable,
});

const errorResponse = (
  router: CoreRouter,
  cause: Cause.Cause<UploadFailure>
): Effect.Effect<Response> =>
  Effect.gen(function* respondWithError() {
    yield* logRedacted(cause);

    const error = puppyError(cause);
    const policy = errorPolicy[error.code];
    const failure = Option.getOrUndefined(Cause.findErrorOption(cause));

    const status =
      failure?._tag === "Unroutable" ? failure.status : policy.status;

    const headers = status === 405 ? { ...noStore, allow: methods } : noStore;
    const retryable = policy.retryable && failure?._tag !== "ReceiptCollision";

    if (policy.carries !== "data") {
      const hint =
        failure?._tag === "HostRefusedBody"
          ? { hint: "BODY_SIZE_LIMIT" as const }
          : {};

      return Response.json(
        { ...errorBody(error, retryable), ...hint },
        { headers, status }
      );
    }

    const data = yield* router.puppy.formatError(error);

    return Option.match(data, {
      onNone: () =>
        Response.json(errorBody(puppyError(Cause.die(error)), true), {
          headers: noStore,
          status: 500,
        }),
      onSome: (formatted) =>
        Response.json(
          { ...errorBody(error, retryable), data: formatted },
          { headers, status }
        ),
    });
  });

const withCors = (
  router: CoreRouter,
  request: Request,
  response: Response
): Response => {
  const origin = request.headers.get("origin");

  if (router.puppy.corsOrigins.size > 0) {
    response.headers.append("vary", "origin");
  }

  if (origin !== null && router.puppy.corsOrigins.has(origin)) {
    response.headers.set("access-control-allow-origin", origin);
  }

  return response;
};

export const fetchEffect = (
  router: CoreRouter,
  request: Request,
  context: Effect.Effect<unknown, HookError>
): Effect.Effect<Response, never, CoreServices> =>
  Option.match(mountOf(router, request), {
    onNone: () =>
      dispatch(router, request, context).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : errorResponse(router, cause)
        ),
        Effect.map((response) => withCors(router, request, response))
      ),
    onSome: (mount) => serveEffect(router, mount, request, context),
  });
