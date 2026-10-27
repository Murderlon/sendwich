import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type {
  AuthorizeResponse,
  AuthorizedFile,
  FileRejection,
  Json,
  RestrictionConfig,
  RouteConfigJson,
  WireFile,
} from "#protocol";
import {
  authorizeRequest,
  checkFile,
  decodeJson,
  toJson,
  normalizeRestrictions,
  routeParam,
} from "#protocol";

import type { StorageKey } from "./domain.js";
import { storageKey } from "./domain.js";
import type { PuppyError } from "./errors.js";
import type {
  HookError,
  ReceiptCollision,
  StorageFailure,
} from "./failures.js";
import {
  BadRequest,
  FileRefused,
  fromHook,
  InvalidHookResult,
} from "./failures.js";
import { claim, decodeGrant } from "./receipts.js";
import type { CoreServices } from "./services.js";
import { invokeUser, newUploadId } from "./services.js";
import type {
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "./standard-schema.js";
import type { Storage } from "./storage.js";
import { defineStorage } from "./storage.js";
import { sealToken } from "./tickets.js";
import type {
  AuthorizedRoute,
  DeclaredFile,
  FetchOptions,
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
  readonly formatError: (
    error: PuppyError
  ) => Effect.Effect<Option.Option<Json>>;
  readonly corsOrigins: ReadonlySet<string>;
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
  readonly configBody: string;
  readonly configTag: string;
}

const drafts = new WeakMap<AuthorizedRoute, RouteDefinition>();

export interface RouterHandle {
  readonly $types?: unknown;
  readonly fetch: (
    request: Request,
    options: FetchOptions<never>
  ) => Promise<Response>;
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
): CoreRouter => {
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

  const config = Object.freeze(
    Object.fromEntries(
      compiled.map((route) => [route.name, route.definition.restrictions])
    )
  );

  const configBody = JSON.stringify(config);

  return {
    config,
    configBody,
    configTag: `"${Hash.string(configBody)}"`,
    puppy,
    routes: new Map(compiled.map((route) => [route.name, route])),
  };
};

export const registerRouter = <H extends RouterHandle>(
  core: CoreRouter,
  handle: H
): H => {
  const frozen = Object.freeze(handle);

  routers.set(frozen, core);

  return frozen;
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

const authorizeBodyLimit = 1_000_000;

const decodeAuthorize = decodeJson(authorizeRequest);

const readBody = (request: Request): Effect.Effect<string, BadRequest> => {
  let size = 0;

  const tooLarge = new BadRequest({
    field: undefined,
    reason: `The authorize request body is larger than ${authorizeBodyLimit} bytes. Send fewer files or smaller meta in one batch.`,
  });

  return Stream.fromReadableStream({
    evaluate: () => request.body ?? Stream.toReadableStream(Stream.empty),
    onError: () =>
      new BadRequest({
        field: undefined,
        reason: "The authorize request body could not be read. Send it again.",
      }),
  }).pipe(
    Stream.mapEffect((chunk: Uint8Array) => {
      size += chunk.byteLength;

      return size > authorizeBodyLimit
        ? Effect.fail(tooLarge)
        : Effect.succeed(chunk);
    }),
    Stream.mkUint8Array,
    Effect.map((body) => new TextDecoder().decode(body))
  );
};

const issuePath = (path: StandardSchemaV1Issue["path"]): string =>
  (path ?? [])
    .map((segment) => {
      const key = Predicate.isPropertyKey(segment) ? segment : segment.key;

      return Predicate.isNumber(key) ? `[${key}]` : `.${String(key)}`;
    })
    .join("");

const parseWith = (
  standard: StandardSchemaV1,
  stage: "input" | "fileMeta",
  field: string,
  value: Json | undefined
): Effect.Effect<Json | undefined, BadRequest | HookError> =>
  invokeUser(stage, standard["~standard"].validate, value).pipe(
    Effect.flatMap((result) => {
      if (result.issues !== undefined) {
        const [issue] = result.issues;
        const at = `${field}${issuePath(issue?.path)}`;

        return Effect.fail(
          new BadRequest({
            field: at,
            reason: `${at}: ${issue?.message ?? "is not valid"}`,
          })
        );
      }

      if (result.value === undefined) {
        return Effect.succeed(result.value);
      }

      return Option.match(toJson(result.value), {
        onNone: () =>
          Effect.die(
            new InvalidHookResult({
              reason: `the ${stage} schema produced a value that JSON.stringify cannot serialize`,
              stage,
            })
          ),
        onSome: Effect.succeed,
      });
    })
  );

const refuse = (
  route: CoreRoute,
  file: WireFile,
  index: number,
  rejection: FileRejection
): FileRefused =>
  rejection.reason === "type"
    ? new FileRefused({
        code: "invalid_type",
        field: `files[${index}].type`,
        reason: `Route "${route.name}" does not accept ${file.type}. Upload a file of an accepted type.`,
      })
    : new FileRefused({
        code: "too_large",
        field: `files[${index}].size`,
        reason: `"${file.name}" is ${file.size} bytes, over the ${rejection.maxSize}-byte limit for ${file.type}. Upload a smaller file.`,
      });

export const authorizeBatch = (
  router: CoreRouter,
  route: CoreRoute,
  request: Request,
  context: Effect.Effect<unknown, HookError>
): Effect.Effect<
  AuthorizeResponse,
  BadRequest | FileRefused | HookError | ReceiptCollision | StorageFailure,
  CoreServices
> =>
  Effect.gen(function* authorizeFiles() {
    const body = yield* readBody(request).pipe(
      Effect.flatMap((text) =>
        Result.match(decodeAuthorize(text), {
          onFailure: (error) =>
            Effect.fail(
              new BadRequest({
                field: error.field ?? undefined,
                reason: error.message,
              })
            ),
          onSuccess: Effect.succeed,
        })
      )
    );

    const { restrictions } = route.definition;

    if (body.files.length > restrictions.maxFiles) {
      return yield* new BadRequest({
        field: "files",
        reason: `Route "${route.name}" takes at most ${restrictions.maxFiles} files in one batch, and ${body.files.length} were sent.`,
      });
    }

    const accepted = yield* Effect.all(
      body.files.map((file, index) =>
        Result.match(checkFile(restrictions, file), {
          onFailure: (rejection) =>
            Effect.fail(refuse(route, file, index, rejection)),
          onSuccess: ({ known }) => Effect.succeed({ file, known }),
        })
      )
    );

    const input = yield* Option.match(route.definition.input, {
      onNone: () => Effect.undefined,
      onSome: (schema) => parseWith(schema, "input", "input", body.input),
    });

    const declared = yield* Effect.all(
      accepted.map(({ file, known }, index) =>
        Option.match(route.definition.fileMeta, {
          onNone: () => Effect.succeed<Json | undefined>({}),
          onSome: (schema) =>
            parseWith(schema, "fileMeta", `files[${index}].meta`, file.meta),
        }).pipe(
          Effect.map((meta) => ({
            ext: known.ext,
            meta: meta ?? {},
            name: file.name,
            relativePath: file.relativePath,
            size: file.size,
            type: known.type,
          }))
        )
      )
    );

    const ctx = yield* context;

    const returned = yield* Option.match(route.definition.authorize, {
      onNone: () => Effect.succeed<Json>({}),
      onSome: (authorize) =>
        invokeUser("authorize", authorize, {
          ctx,
          files: declared,
          input,
          request,
        }),
    });

    const claims = yield* Option.match(toJson(returned), {
      onNone: () =>
        Effect.die(
          new InvalidHookResult({
            reason:
              "authorize returned claims that JSON.stringify cannot serialize. Return plain objects, arrays, strings, numbers, booleans or null.",
            stage: "authorize",
          })
        ),
      onSome: Effect.succeed,
    });

    const target = {
      kind: "handler",
      method: "PUT",
      url: `${new URL(request.url).pathname}?${routeParam}=${encodeURIComponent(route.name)}`,
    } as const;

    const grantFile = (file: (typeof declared)[number]) =>
      Effect.gen(function* signFile() {
        const id = yield* newUploadId;
        const key = yield* route.key({ claims, file: { ...file, id }, input });

        const signed = {
          claims,
          file,
          id,
          key,
          route: route.name,
          storageId: route.storage.id,
          target: target.kind,
        };

        const grant = yield* Result.match(
          decodeGrant(input === undefined ? signed : { ...signed, input }),
          {
            onFailure: (error) =>
              Effect.die(
                new InvalidHookResult({
                  reason: `authorize returned claims that cannot be signed: ${error.message}`,
                  stage: "authorize",
                })
              ),
            onSuccess: Effect.succeed,
          }
        );

        yield* claim(route, grant);

        const token = yield* sealToken(router, grant);

        return { id, target, token } satisfies AuthorizedFile;
      });

    return { files: yield* Effect.all(declared.map(grantFile)) };
  });
