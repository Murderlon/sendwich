import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { DefaultErrorData, Json } from "#protocol";
import { isJson } from "#protocol";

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
import type { CoreServeOptions } from "./serve.js";
import { compileServe, serveEffect } from "./serve.js";
import { invokeUser, webCryptoLayer } from "./services.js";
import { defineStorage } from "./storage.js";
import type {
  FetchOptions,
  Puppy,
  PuppyOptions,
  RouteConfig,
  RouteMap,
  Router,
} from "./types.js";

export type {
  Accept,
  AcceptRule,
  DefaultErrorData,
  RestrictionConfig,
  ServerErrorCode,
  Size,
  SizeUnit,
} from "#protocol";

export { AlreadyExists, PuppyError, RefError } from "./errors.js";

export type { RefErrorCode } from "./errors.js";

export type { StandardSchemaV1 } from "./standard-schema.js";

export { defineStorage } from "./storage.js";

export type {
  ByteRange,
  ObjectBody,
  ObjectHead,
  PutOptions,
  Storage,
} from "./storage.js";

export type {
  AuthorizedRoute,
  DeclaredFile,
  FetchOptions,
  FilesApi,
  FormValue,
  HookArgs,
  InferRoute,
  JsonSafe,
  KeyFile,
  MaybePromise,
  PublicAccess,
  Puppy,
  PuppyOptions,
  Route,
  RouteBuilder,
  RouteConfig,
  RouteContract,
  RouteMap,
  RouteOptions,
  Router,
  ServeOptions,
  ServeRule,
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
  <Data>(format: PuppyOptions<Data>["formatError"]) =>
  (error: PuppyError): Effect.Effect<Option.Option<Json>> =>
    format === undefined
      ? Effect.succeedSome({ message: error.message })
      : invokeUser("formatError", format, { error }).pipe(
          Effect.map(Option.liftPredicate(isJson)),
          Effect.orElseSucceed(Option.none<Json>)
        );

export const createPuppy =
  <Context>() =>
  <Data = DefaultErrorData>(
    options: PuppyOptions<Data>
  ): Puppy<Context, Data> => {
    const puppy = {
      corsOrigins: parseOrigins(options.cors?.origins ?? []),
      formatError: formatErrorWith(options.formatError),
      secrets: parseSecrets(options.secret),
      storage: defineStorage(options.storage),
    };

    const layer = webCryptoLayer(globalThis.crypto);

    // SAFETY: the staged route types are a compile-time view of defineRoute's builder, and p.router rejects a route without authorize at runtime.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- generic hook types erase to the builder's runtime hook types here, the one seam between them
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
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and serve only hands the edge's Promise to the caller
          serve: (request: Request, serveOptions: CoreServeOptions) =>
            toPromise(
              serveEffect(
                core,
                compileServe(core, serveOptions.authorize),
                request,
                invokeUser("context", serveOptions.context)
              ),
              layer
            ),
        });
      },
    } as Puppy<Context, Data>;
  };

export { publicAccess } from "./types.js";

export const routeConfig = <C, R extends RouteMap, D>(
  router: Router<C, R, D>
): RouteConfig<Router<C, R, D>> =>
  // SAFETY: compileRouter builds config with exactly one entry per route name in R.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the router's route names live in its type, and compileRouter keyed config by the same names
  coreRouter(router).config as RouteConfig<Router<C, R, D>>;
