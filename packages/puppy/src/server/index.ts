import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { DefaultErrorData } from "#protocol";

import { compileRouter, coreRouter, defineRoute } from "./route.js";
import { defineStorage } from "./storage.js";
import type {
  PublicAccess,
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
  UploadedFile,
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

export const createPuppy =
  <Context>() =>
  <Data = DefaultErrorData>(
    options: PuppyOptions<Data>
  ): Puppy<Context, Data> => {
    const puppy = {
      secrets: parseSecrets(options.secret),
      storage: defineStorage(options.storage),
    };

    // SAFETY: the staged route types are a compile-time view of defineRoute's builder, and p.router rejects a route without authorize at runtime.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- generic hook types erase to the builder's runtime hook types here, the one seam between them
    return {
      route: defineRoute,
      router: (routes) => compileRouter(puppy, routes),
    } as Puppy<Context, Data>;
  };

// SAFETY: the publicAccess brand is type-only; core recognizes this function by identity.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brand exists only in the type system, so no runtime value can carry it
export const publicAccess = Object.freeze(() => ({})) as PublicAccess;

export const routeConfig = <C, R extends RouteMap, D>(
  router: Router<C, R, D>
): RouteConfig<Router<C, R, D>> =>
  // SAFETY: compileRouter builds config with exactly one entry per route name in R.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the router's route names live in its type, and compileRouter keyed config by the same names
  coreRouter(router).config as RouteConfig<Router<C, R, D>>;
