import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ErrorData } from "puppy/server";

import type { Json, RouteConfig, RouteConfigJson, WireError } from "#protocol";
import {
  authorizeResponse,
  checkFile,
  completedResponse,
  decodeJson,
  routeConfigJson,
  routeParam,
  tokenHeader,
  wireError,
} from "#protocol";

import {
  messageOf,
  retrying,
  serverFailure,
  UploadFailure,
} from "./failure.js";
import type {
  Completion,
  Plan,
  Policy,
  PreparedFile,
  Strategy,
} from "./strategy.js";
import type { Reply, TransportPort } from "./transport.js";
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

const read = <A, I>(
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

const endpointOf = (url: string) =>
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

const policyOf = (config: RouteConfig): Policy => ({
  check: (file) => Result.flatMap(checkFile(config, file), () => Result.void),
  config,
});

const fetchConfig = (
  transport: TransportPort,
  cache: Ref.Ref<Option.Option<CachedConfig>>,
  endpoint: URL,
  route: string,
  option: HeadersOption
) =>
  Effect.gen(function* fetchRouteConfig() {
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

type PuppyPlan = Plan<Json, "verified">;

const planOf = (
  transport: TransportPort,
  file: File,
  token: string,
  url: URL
): PuppyPlan => ({
  run: (onLoaded) =>
    transport
      .upload({
        body: file,
        headers: { [tokenHeader]: token },
        method: "PUT",
        onLoaded,
        url,
      })
      .pipe(
        Effect.flatMap((reply) => read(completedResponse, reply, "PUT")),
        Effect.map(
          ({
            key,
            ref,
            result,
            url: fileUrl,
          }): Completion<Json, "verified"> => ({
            key,
            ref,
            result,
            url: fileUrl,
          })
        )
      ),
});

const authorize = (
  transport: TransportPort,
  endpoint: URL,
  route: string,
  input: Json | undefined,
  files: readonly PreparedFile[],
  option: HeadersOption
): Effect.Effect<ReadonlyMap<string, PuppyPlan>, UploadFailure> =>
  Effect.gen(function* authorizeBatch() {
    const body = yield* Effect.try({
      catch: () =>
        serverFailure(
          "puppy/client could not send input and meta as JSON. Make the meta function return JSON values, and pass JSON input."
        ),
      try: () =>
        JSON.stringify({
          files: files.map(({ file, meta, relativePath }) => ({
            meta,
            name: file.name,
            relativePath,
            size: file.size,
            type: file.type,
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

    const plans = yield* Effect.all(
      Array.zipWith(files, granted.files, ({ file }, grant) =>
        Effect.try({
          catch: () =>
            serverFailure(
              `The upload endpoint authorized an upload target puppy cannot read: "${grant.target.url}". Check that the url points at the puppy router.`
            ),
          try: () =>
            planOf(
              transport,
              file,
              grant.token,
              new URL(grant.target.url, endpoint)
            ),
        })
      )
    );

    return new Map(Array.zipWith(files, plans, ({ id }, plan) => [id, plan]));
  });

export interface PuppyOptions {
  readonly url: string;
  readonly route: string;
  readonly cache: Ref.Ref<Option.Option<CachedConfig>>;
  readonly headers: HeadersOption;
  readonly config: unknown;
  readonly attempts: number;
  readonly transport: TransportPort;
}

export const puppyStrategy = ({
  attempts,
  cache,
  config,
  headers,
  route,
  transport,
  url,
}: PuppyOptions): Strategy<Json, "verified"> => {
  const retries = retrying(attempts);

  const known =
    config === undefined
      ? Option.none<Policy>()
      : Schema.decodeUnknownOption(routeConfigJson)({ [route]: config }).pipe(
          Option.flatMap(Record.get(route)),
          Option.map(policyOf)
        );

  return {
    known,
    loadPolicy:
      config === undefined
        ? endpointOf(url).pipe(
            Effect.flatMap((endpoint) =>
              fetchConfig(transport, cache, endpoint, route, headers)
            ),
            Effect.map(policyOf),
            Effect.retry(retries)
          )
        : Effect.fromOption(known).pipe(
            Effect.mapError(() =>
              serverFailure(
                `The config option for "${route}" is not a puppy route config. Pass routeConfig(router).${route} from the server.`
              )
            )
          ),
    prepare: ({ files, input }) =>
      endpointOf(url).pipe(
        Effect.flatMap((endpoint) =>
          authorize(transport, endpoint, route, input, files, headers).pipe(
            Effect.retry(retries)
          )
        )
      ),
  };
};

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
