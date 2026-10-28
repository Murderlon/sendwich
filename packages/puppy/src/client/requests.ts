import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import type { ErrorData } from "puppy/server";

import type { Json, RouteConfigJson, WireError } from "#protocol";
import {
  authorizeResponse,
  decodeJson,
  routeConfigJson,
  routeParam,
  wireError,
} from "#protocol";

import { messageOf, serverFailure, UploadFailure } from "./failure.js";
import type { Grant, Tracked } from "./lifecycle.js";
import type { Reply } from "./transport.js";
import { Transport } from "./transport.js";
import type { ClientOptions, UploadError } from "./types.js";

export interface CachedConfig {
  readonly etag: string;
  readonly config: RouteConfigJson;
}

const fromWire = (error: WireError): UploadError => {
  switch (error.code) {
    case "bad_input":
    case "forbidden": {
      const data: unknown = error.data;

      return {
        code: error.code,
        // SAFETY: data is what the server's formatError returned, and Register declares that shape for the whole app.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the app's Register declaration is the only description of formatError's JSON, so it cannot be parsed here
        data: data as ErrorData,
        message: error.message,
        retryable: false,
      };
    }

    case "invalid_type":
    case "too_large": {
      const { code, hint, message } = error;

      return hint === undefined
        ? { code, message, retryable: false }
        : { code, hint, message, retryable: false };
    }

    case "expired":
    case "server": {
      return {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      };
    }

    case "timeout": {
      return { code: error.code, message: error.message, retryable: true };
    }

    default: {
      return absurd(error);
    }
  }
};

export type Method = "GET" | "POST" | "PUT";

const platformError = (reply: Reply, method: Method): UploadError => {
  if (reply.status === 413) {
    return {
      code: "too_large",
      hint: "PLATFORM_LIMIT",
      message: `A proxy or platform in front of the upload endpoint refused the body as too large (status 413). Raise its body size limit.`,
      retryable: false,
    };
  }

  if (reply.status === 405 && method === "PUT") {
    return {
      code: "server",
      message: `The upload endpoint answered the PUT with 405 without a puppy error body, so the PUT never reached puppy. Export PUT from the route handler, as in export const { GET, POST, PUT } = toNextHandler(uploadRouter), and make sure the host routes PUT requests to puppy.`,
      retryable: false,
    };
  }

  return {
    code: "server",
    message: `The upload endpoint answered ${reply.status} without a puppy error body. Check that the url points at the puppy router.`,
    retryable: reply.status >= 500,
  };
};

export const read = <A, I>(
  schema: Schema.Codec<A, I>,
  reply: Reply,
  method: Method
) =>
  reply.status === 200
    ? Effect.fromResult(decodeJson(schema)(reply.text)).pipe(
        Effect.mapError((decode) =>
          serverFailure(
            `The upload endpoint answered with a body puppy cannot read: ${decode.message}`
          )
        )
      )
    : Effect.fail(
        new UploadFailure({
          error: Result.match(decodeJson(wireError)(reply.text), {
            onFailure: () => platformError(reply, method),
            onSuccess: fromWire,
          }),
        })
      );

export type HeadersOption = ClientOptions["headers"];

const headersFailure = (cause: unknown) =>
  serverFailure(
    `puppy/client could not build request headers from the headers option of createClient: ${messageOf(cause)}. Return an object of header names to string values.`
  );

const headersWith = (
  option: HeadersOption,
  own: Readonly<Record<string, string>>
) =>
  Effect.tryPromise({
    catch: headersFailure,
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the headers option may answer with an object or a Promise
    try: () =>
      Promise.resolve(Predicate.isFunction(option) ? option() : option),
  }).pipe(
    Effect.flatMap((custom) =>
      Effect.try({
        catch: headersFailure,
        try: () => {
          const headers = new Headers(custom);

          for (const [name, value] of Object.entries(own)) {
            headers.set(name, value);
          }

          return headers;
        },
      })
    )
  );

export const endpointOf = (url: string) =>
  Effect.try({
    catch: () =>
      serverFailure(
        `puppy/client cannot resolve the url "${url}". Outside the browser, pass an absolute url such as "http://localhost:3000/api/upload" to createClient.`
      ),
    try: () => {
      const host: unknown = globalThis;

      return new URL(
        url,
        Predicate.hasProperty(host, "location") &&
          Predicate.hasProperty(host.location, "href") &&
          Predicate.isString(host.location.href)
          ? host.location.href
          : undefined
      );
    },
  });

export const fetchConfig = (
  cache: Ref.Ref<Option.Option<CachedConfig>>,
  endpoint: URL,
  route: string,
  option: HeadersOption
) =>
  Effect.gen(function* fetchRouteConfig() {
    const transport = yield* Transport;
    const cached = yield* Ref.get(cache);

    const headers = yield* headersWith(
      option,
      Option.match(cached, {
        onNone: () => ({}),
        onSome: ({ etag }) => ({ "if-none-match": etag }),
      })
    );

    const reply = yield* transport.send(new Request(endpoint, { headers }));

    const config =
      reply.status === 304 && Option.isSome(cached)
        ? cached.value.config
        : yield* read(routeConfigJson, reply, "GET");

    if (reply.etag !== null) {
      yield* Ref.set(cache, Option.some({ config, etag: reply.etag }));
    }

    return yield* Record.get(config, route).pipe(
      Effect.fromOption,
      Effect.mapError(() =>
        serverFailure(
          `The upload endpoint has no route named "${route}". Its routes are ${Record.keys(config).join(", ")}.`
        )
      )
    );
  });

export const authorize = (
  endpoint: URL,
  route: string,
  input: Json | undefined,
  files: readonly Tracked[],
  option: HeadersOption
): Effect.Effect<ReadonlyMap<string, Grant>, UploadFailure, Transport> =>
  Effect.gen(function* authorizeBatch() {
    const transport = yield* Transport;

    const body = yield* Effect.try({
      catch: () =>
        serverFailure(
          "puppy/client could not send input and meta as JSON. Make the meta function return JSON values, and pass JSON input."
        ),
      try: () =>
        JSON.stringify({
          files: files.map(({ view }) => ({
            meta: view.meta,
            name: view.name,
            relativePath: view.relativePath,
            size: view.size,
            type: view.type,
          })),
          input,
        }),
    });

    const target = new URL(endpoint);

    target.searchParams.set(routeParam, route);

    const headers = yield* headersWith(option, {
      "content-type": "application/json",
      origin: endpoint.origin,
    });

    const reply = yield* transport.send(
      new Request(target, { body, headers, method: "POST" })
    );

    const granted = yield* read(authorizeResponse, reply, "POST");

    if (granted.files.length !== files.length) {
      return yield* serverFailure(
        `The upload endpoint authorized ${granted.files.length} files for ${files.length} sent.`
      );
    }

    const targets = yield* Effect.all(
      granted.files.map((grant) =>
        Effect.try({
          catch: () =>
            serverFailure(
              `The upload endpoint authorized an upload target puppy cannot read: "${grant.target.url}". Check that the url points at the puppy router.`
            ),
          try: (): Grant => ({
            token: grant.token,
            url: new URL(grant.target.url, endpoint),
          }),
        })
      )
    );

    return new Map(
      Array.zipWith(files, targets, ({ view }, grant) => [view.id, grant])
    );
  });

const abortedBy = (signal: AbortSignal) =>
  Effect.callback<never>((resume) => {
    const abort = () => {
      resume(Effect.die(signal.reason));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

export const withSignal = <A, E, R>(
  program: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined
): Effect.Effect<A, E, R> =>
  signal === undefined ? program : Effect.raceFirst(abortedBy(signal), program);
