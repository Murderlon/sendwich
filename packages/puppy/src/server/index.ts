import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { Json } from "#protocol";
import { toJson } from "#protocol";

import { toPromise } from "./edge.js";
import type { PuppyError } from "./errors.js";
import { filesApi } from "./files.js";
import { fetchEffect } from "./http.js";
import {
  compileRouter,
  coreRouter,
  defineRoute,
  registerRouter,
} from "./route.js";
import { invokeUser, webCryptoLayer } from "./services.js";
import { parseStorage } from "./storage.js";
import type {
  FetchOptions,
  Puppy,
  PuppyOptions,
  RouteMap,
  Router,
  RouterConfig,
} from "./types.js";

export type {
  Accept,
  AcceptRule,
  RouteConfig,
  ServerErrorCode,
  Size,
  SizeUnit,
} from "#protocol";

export { PuppyError, RefError } from "./errors.js";

export type { RefErrorCode } from "./errors.js";

export type {
  ByteRange,
  ObjectBody,
  ObjectHead,
  PresignOptions,
  PresignedUpload,
  PutOptions,
  PutOutcome,
  Storage,
} from "./storage.js";

export type {
  DeclaredFile,
  ErrorData,
  FetchOptions,
  FilesApi,
  FormValue,
  HookArgs,
  InferRoute,
  KeyFile,
  Puppy,
  PuppyOptions,
  ReadRule,
  Register,
  Route,
  RouteContract,
  RouteDefinition,
  RouteMap,
  Router,
  RouterConfig,
  StoredFile,
  UploadBody,
  UploadedFile,
  UrlExpiry,
  VerifiedFile,
} from "./types.js";

const minimumSecretBytes = 32;

const secret = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const bytes = new TextEncoder().encode(value).length;

    return (
      bytes >= minimumSecretBytes ||
      `puppy needs a secret of at least ${minimumSecretBytes} bytes, and this one has ${bytes}. Generate one with \`openssl rand -base64 32\`.`
    );
  })
);

const decodeSecrets = Schema.decodeUnknownResult(
  Schema.Union([secret, Schema.NonEmptyArray(secret)])
);

const parseSecrets = (
  value: PuppyOptions["secret"]
): readonly [string, ...string[]] => {
  if (value === undefined) {
    throw new TypeError(
      `puppy needs a secret, and none was passed. Set secret to a random string of at least ${minimumSecretBytes} bytes, such as process.env.PUPPY_SECRET.`
    );
  }

  return Result.match(decodeSecrets(value), {
    onFailure: (error) => {
      throw new TypeError(error.message);
    },
    onSuccess: (secrets) => (Predicate.isString(secrets) ? [secrets] : secrets),
  });
};

const parseOrigins = (origins: readonly string[]): ReadonlySet<string> =>
  new Set(
    origins.map((origin) => {
      if (!URL.canParse(origin)) {
        throw new TypeError(
          `cors.origins lists "${origin}", which is not a URL origin. List origins such as "https://app.example.com".`
        );
      }

      return new URL(origin).origin;
    })
  );

const formatErrorWith =
  (format: PuppyOptions["formatError"]) =>
  (error: PuppyError): Effect.Effect<Option.Option<Json>> =>
    format === undefined
      ? Effect.succeedSome({ message: error.message })
      : invokeUser("formatError", format, { error }).pipe(
          Effect.map(toJson),
          Effect.orElseSucceed(Option.none<Json>)
        );

export const createPuppy = <Context>(options: PuppyOptions): Puppy<Context> => {
  const puppy = {
    corsOrigins: parseOrigins(options.cors?.origins ?? []),
    formatError: formatErrorWith(options.formatError),
    secrets: parseSecrets(options.secret),
    storage: parseStorage(options.storage),
  };

  const layer = webCryptoLayer(globalThis.crypto);

  // SAFETY: the route types are a compile-time view of the definition defineRoute parses at runtime.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- generic hook types erase to the runtime hook types defineRoute parses, the one seam between them
  return {
    route: defineRoute,
    router: (routes) => {
      const core = compileRouter(puppy, routes);

      return registerRouter(core, {
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and fetch only hands the edge's Promise to the caller
        fetch: (request: Request, fetchOptions: FetchOptions<unknown>) =>
          toPromise(
            fetchEffect(
              core,
              request,
              invokeUser("context", fetchOptions.context)
            ),
            layer
          ),
        files: filesApi(core, layer),
      });
    },
  } as Puppy<Context>;
};

export const routeConfig = <Context, Routes extends RouteMap>(
  router: Router<Context, Routes>
): RouterConfig<Router<Context, Routes>> =>
  // SAFETY: compileRouter builds config with exactly one entry per route name in Routes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the router's route names live in its type, and compileRouter keyed config by the same names
  coreRouter(router).config as RouterConfig<Router<Context, Routes>>;
