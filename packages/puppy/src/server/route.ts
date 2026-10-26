import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { Json, RestrictionConfig, RouteConfigJson } from "#protocol";
import { normalizeRestrictions } from "#protocol";

import type { StorageKey } from "./domain.js";
import { storageKey } from "./domain.js";
import type { PuppyError } from "./errors.js";
import type { HookError } from "./failures.js";
import { fromHook, InvalidHookResult } from "./failures.js";
import type { StandardSchemaV1 } from "./standard-schema.js";
import type { Storage } from "./storage.js";
import { defineStorage } from "./storage.js";
import type {
  AuthorizedRoute,
  DeclaredFile,
  HookArgs,
  KeyFile,
  MaybePromise,
  RouteContract,
  RouteMap,
  RouteOptions,
  routeTypes,
} from "./types.js";

export interface AuthorizeArgs {
  readonly ctx: unknown;
  readonly request: Request;
  readonly input: Json | undefined;
  readonly files: readonly DeclaredFile<Json>[];
}

export interface KeyArgs {
  readonly claims: Json;
  readonly input: Json | undefined;
  readonly file: KeyFile<Json>;
}

export interface UploadedArgs extends HookArgs<Json | undefined, Json, Json> {
  readonly request: Request;
}

export interface ErrorArgs extends HookArgs<Json | undefined, Json, Json> {
  readonly error: PuppyError;
}

export type AuthorizeHook = (args: AuthorizeArgs) => MaybePromise<Json>;

export type KeyHook = (args: KeyArgs) => string;

export type UploadedHook = (
  args: UploadedArgs
) => MaybePromise<Json | undefined>;

export type ErrorHook = (args: ErrorArgs) => MaybePromise<void>;

export interface RouteDefinition {
  readonly restrictions: RestrictionConfig;
  readonly storage: Option.Option<Storage>;
  readonly input: Option.Option<StandardSchemaV1>;
  readonly fileMeta: Option.Option<StandardSchemaV1>;
  readonly authorize: Option.Option<AuthorizeHook>;
  readonly key: Option.Option<KeyHook>;
  readonly onUploaded: Option.Option<UploadedHook>;
  readonly onError: Option.Option<ErrorHook>;
}

export interface RouteValue extends AuthorizedRoute {
  readonly [routeTypes]: RouteContract;
  readonly authorize: (fn: AuthorizeHook) => RouteValue;
  readonly key: (fn: KeyHook) => RouteValue;
  readonly onUploaded: (fn: UploadedHook) => RouteValue;
  readonly onError: (fn: ErrorHook) => RouteValue;
}

export interface PuppyCore {
  readonly storage: Storage;
  readonly secrets: readonly [string, ...string[]];
}

export interface CoreRoute {
  readonly name: string;
  readonly storage: Storage;
  readonly definition: RouteDefinition;
  readonly key: (args: KeyArgs) => Effect.Effect<StorageKey, HookError>;
}

export interface CoreRouter {
  readonly puppy: PuppyCore;
  readonly routes: ReadonlyMap<string, CoreRoute>;
  readonly config: RouteConfigJson;
}

const drafts = new WeakMap<AuthorizedRoute, RouteDefinition>();

export interface RouterHandle {
  readonly $types?: unknown;
}

const routers = new WeakMap<RouterHandle, CoreRouter>();

const draft = (definition: RouteDefinition): RouteValue => {
  const stages = {
    authorize: (fn: AuthorizeHook) =>
      draft({ ...definition, authorize: Option.some(fn) }),
    key: (fn: KeyHook) => draft({ ...definition, key: Option.some(fn) }),
    onError: (fn: ErrorHook) =>
      draft({ ...definition, onError: Option.some(fn) }),
    onUploaded: (fn: UploadedHook) =>
      draft({ ...definition, onUploaded: Option.some(fn) }),
  };

  // SAFETY: the authorized and routeTypes keys are type-only markers with no runtime value; drafts records which stages ran.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the markers exist only in the type system, so no runtime value can carry them
  const value = Object.freeze(stages) as RouteValue;

  drafts.set(value, definition);

  return value;
};

const isStandardProps = Schema.is(
  Schema.Struct({
    validate: Schema.declare(Predicate.isFunction),
    vendor: Schema.String,
    version: Schema.Literal(1),
  })
);

const standardSchema = Schema.declare(
  (value): value is StandardSchemaV1 =>
    Predicate.hasProperty(value, "~standard") &&
    isStandardProps(value["~standard"]),
  { expected: "a Standard Schema V1" }
);

const routeSchemas = Schema.Struct({
  fileMeta: Schema.optional(standardSchema),
  input: Schema.optional(standardSchema),
});

const decodeRouteSchemas = Schema.decodeUnknownResult(routeSchemas);

const routeProblem = (message: string): TypeError =>
  new TypeError(`puppy route options are not valid: ${message}`);

export const defineRoute = (options: RouteOptions): RouteValue => {
  const restrictions = normalizeRestrictions({
    ...options,
    inputRequired: options.input !== undefined,
  });

  if (Result.isFailure(restrictions)) {
    throw routeProblem(restrictions.failure.message);
  }

  const schemas = decodeRouteSchemas(options);

  if (Result.isFailure(schemas)) {
    throw routeProblem(
      `${schemas.failure.message}. Pass a Standard Schema, such as Schema.toStandardSchemaV1(MySchema).`
    );
  }

  const storage = Option.map(
    Option.fromNullishOr(options.storage),
    defineStorage
  );

  return draft({
    authorize: Option.none(),
    fileMeta: Option.fromNullishOr(options.fileMeta),
    input: Option.fromNullishOr(options.input),
    key: Option.none(),
    onError: Option.none(),
    onUploaded: Option.none(),
    restrictions: restrictions.success,
    storage,
  });
};

const decodeKey = Schema.decodeUnknownResult(storageKey);

const compileKey =
  (hook: RouteDefinition["key"]) =>
  (args: KeyArgs): Effect.Effect<StorageKey, HookError> =>
    Effect.try({
      catch: fromHook("key"),
      try: () =>
        Option.match(hook, {
          onNone: () => `${args.file.id}${args.file.ext}`,
          onSome: (key) => key(args),
        }),
    }).pipe(
      Effect.flatMap((key) =>
        Result.match(decodeKey(key), {
          onFailure: (error) =>
            Effect.die(
              new InvalidHookResult({ reason: error.message, stage: "key" })
            ),
          onSuccess: Effect.succeed,
        })
      )
    );

const reservedName = (name: string): boolean =>
  name.length === 0 || name === "then" || name.startsWith("$");

const compileRoute = (
  puppy: PuppyCore,
  name: string,
  value: AuthorizedRoute
): CoreRoute => {
  if (reservedName(name)) {
    throw new TypeError(
      `Route name "${name}" is reserved. Rename the route; names cannot be empty, "then", or start with "$".`
    );
  }

  const definition = drafts.get(value);

  if (definition === undefined || Option.isNone(definition.authorize)) {
    throw new TypeError(
      `Route "${name}" has no authorize stage. Add .authorize(...) to check the user, or .authorize(publicAccess) for a public route.`
    );
  }

  return {
    definition,
    key: compileKey(definition.key),
    name,
    storage: Option.getOrElse(definition.storage, () => puppy.storage),
  };
};

const storagesClash = (left: Storage, right: Storage): boolean =>
  left !== right &&
  (left.id === right.id ||
    (left.mount !== undefined && left.mount === right.mount));

export const compileRouter = (
  puppy: PuppyCore,
  routes: RouteMap
): RouterHandle => {
  const compiled = Object.entries(routes).map(([name, value]) =>
    compileRoute(puppy, name, value)
  );

  for (const [index, route] of compiled.entries()) {
    const earlier = compiled
      .slice(0, index)
      .find((other) => storagesClash(other.storage, route.storage));

    if (earlier !== undefined) {
      throw new TypeError(
        `Routes "${earlier.name}" and "${route.name}" use two different storages with the same id or mount ("${route.storage.id}"). Give each storage its own id and mount, or share one storage object.`
      );
    }
  }

  const router: RouterHandle = Object.freeze({});

  routers.set(router, {
    config: Object.freeze(
      Object.fromEntries(
        compiled.map((route) => [route.name, route.definition.restrictions])
      )
    ),
    puppy,
    routes: new Map(compiled.map((route) => [route.name, route])),
  });

  return router;
};

export const coreRouter = (router: RouterHandle): CoreRouter => {
  const core = routers.get(router);

  if (core === undefined) {
    throw new TypeError(
      "Expected a router built by p.router(...). Pass the value p.router returned."
    );
  }

  return core;
};
