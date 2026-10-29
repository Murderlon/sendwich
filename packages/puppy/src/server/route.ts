import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type {
  Accept,
  AuthorizeResponse,
  AuthorizedFile,
  FileRejection,
  Json,
  RouteConfig,
  RouteConfigJson,
  Size,
  UploadTarget,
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

import { readCapped } from "./content.js";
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
import { invokeUser, newUploadId, storagePort } from "./services.js";
import type {
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "./standard-schema.js";
import type { Storage } from "./storage.js";
import { parseStorage } from "./storage.js";
import type { Grant } from "./tickets.js";
import { sealToken } from "./tickets.js";
import type {
  DeclaredFile,
  FetchOptions,
  HookArgs,
  KeyFile,
  MaybePromise,
  RouteContract,
  RouteMap,
  routeTypes,
} from "./types.js";

interface AuthorizeArgs {
  readonly context: unknown;
  readonly request: Request;
  readonly input: Json | undefined;
  readonly files: readonly DeclaredFile<Json>[];
}

export interface KeyArgs {
  readonly claims: Json;
  readonly input: Json | undefined;
  readonly file: KeyFile<Json>;
}

interface UploadedArgs extends HookArgs<Json | undefined, Json, Json> {
  readonly request: Request;
}

interface ErrorArgs extends HookArgs<Json | undefined, Json, Json> {
  readonly error: PuppyError;
}

type AuthorizeHook = (args: AuthorizeArgs) => MaybePromise<Json>;

type KeyHook = (args: KeyArgs) => string;

type UploadedHook = (args: UploadedArgs) => MaybePromise<Json | undefined>;

type ErrorHook = (args: ErrorArgs) => MaybePromise<void>;

export type ReadHook = (args: {
  readonly context: unknown;
  readonly claims: unknown;
}) => MaybePromise<boolean>;

interface RouteSpec {
  readonly restrictions: RouteConfig;
  readonly storage: Option.Option<Storage>;
  readonly input: Option.Option<StandardSchemaV1>;
  readonly meta: Option.Option<StandardSchemaV1>;
  readonly authorize: AuthorizeHook;
  readonly read: Option.Option<ReadHook | "public">;
  readonly key: Option.Option<KeyHook>;
  readonly onUploaded: Option.Option<UploadedHook>;
  readonly onError: Option.Option<ErrorHook>;
}

interface RouteValue {
  readonly [routeTypes]: RouteContract;
}

interface PuppyCore {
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
  readonly definition: RouteSpec;
  readonly key: (args: KeyArgs) => Effect.Effect<StorageKey, HookError>;
}

export interface Mount {
  readonly path: string;
  readonly storage: Storage;
}

export interface CoreRouter {
  readonly puppy: PuppyCore;
  readonly mounts: readonly Mount[];
  readonly routes: ReadonlyMap<string, CoreRoute>;
  readonly config: RouteConfigJson;
  readonly configBody: string;
  readonly configTag: string;
}

const specs = new WeakMap<RouteValue, RouteSpec>();

interface RouterHandle {
  readonly $types?: unknown;
  readonly fetch: (
    request: Request,
    options: FetchOptions<never>
  ) => Promise<Response>;
}

const routers = new WeakMap<RouterHandle, CoreRouter>();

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

const hook = Schema.declare(Predicate.isFunction, {
  expected: "a function",
});

const routeHooks = Schema.Struct({
  authorize: hook,
  input: Schema.optional(standardSchema),
  key: Schema.optional(hook),
  meta: Schema.optional(standardSchema),
  onError: Schema.optional(hook),
  onUploaded: Schema.optional(hook),
  read: Schema.optional(Schema.Union([Schema.Literal("public"), hook])),
});

const decodeRouteHooks = Schema.decodeUnknownResult(routeHooks);

const routeProblem = (message: string): TypeError =>
  new TypeError(`puppy route options are not valid: ${message}`);

interface RouteInput {
  readonly accept: Accept;
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly storage?: Storage;
  readonly input?: StandardSchemaV1;
  readonly meta?: StandardSchemaV1;
  readonly authorize: AuthorizeHook;
  readonly read?: ReadHook | "public";
  readonly key?: KeyHook;
  readonly onUploaded?: UploadedHook;
  readonly onError?: ErrorHook;
}

export const defineRoute = (definition: RouteInput): RouteValue => {
  const restrictions = normalizeRestrictions({
    ...definition,
    inputRequired: definition.input !== undefined,
  });

  if (Result.isFailure(restrictions)) {
    throw routeProblem(restrictions.failure.message);
  }

  const hooks = decodeRouteHooks(definition);

  if (Result.isFailure(hooks)) {
    throw routeProblem(
      `${hooks.failure.message}. Pass authorize as a function, such as authorize: () => ({}) for a public upload, read as "public" or a function, and input and meta as Standard Schemas, such as Schema.toStandardSchemaV1(MySchema).`
    );
  }

  const storage = Option.map(
    Option.fromNullishOr(definition.storage),
    parseStorage
  );

  // SAFETY: the routeTypes key is a type-only marker with no runtime value; specs records the parsed definition.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the marker exists only in the type system, so no runtime value can carry it
  const value = Object.freeze({}) as RouteValue;

  specs.set(value, {
    authorize: definition.authorize,
    input: Option.fromNullishOr(definition.input),
    key: Option.fromNullishOr(definition.key),
    meta: Option.fromNullishOr(definition.meta),
    onError: Option.fromNullishOr(definition.onError),
    onUploaded: Option.fromNullishOr(definition.onUploaded),
    read: Option.fromNullishOr(definition.read),
    restrictions: restrictions.success,
    storage,
  });

  return value;
};

const decodeKey = Schema.decodeUnknownResult(storageKey);

const compileKey =
  (keyHook: RouteSpec["key"]) =>
  (args: KeyArgs): Effect.Effect<StorageKey, HookError> =>
    Effect.try({
      catch: fromHook("key"),
      try: () =>
        Option.match(keyHook, {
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
  value: RouteValue
): CoreRoute => {
  if (reservedName(name)) {
    throw new TypeError(
      `Route name "${name}" is reserved. Rename the route; names cannot be empty, "then", or start with "$".`
    );
  }

  const definition = specs.get(value);

  if (definition === undefined) {
    throw new TypeError(
      `Route "${name}" was not built by p.route(...). Pass the value p.route returned.`
    );
  }

  const storage = Option.getOrElse(definition.storage, () => puppy.storage);

  if (Option.isSome(definition.read) && storage.mount === undefined) {
    throw new TypeError(
      `Route "${name}" sets read, but its storage "${storage.id}" has no mount, so puppy has no URL path to serve its files from. read applies only when puppy serves the files: give the storage a root-relative publicUrl, such as fsStorage({ directory, publicUrl: "/files" }), or remove read when a CDN serves them.`
    );
  }

  return {
    definition,
    key: compileKey(definition.key),
    name,
    storage,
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

  const mounts = new Map(
    compiled.flatMap(({ definition, storage }) =>
      Option.isSome(definition.read) && storage.mount !== undefined
        ? [[storage.mount, { path: storage.mount, storage }] as const]
        : []
    )
  );

  return {
    config,
    configBody,
    configTag: `"${Hash.string(configBody)}"`,
    mounts: [...mounts.values()].toSorted(
      (left, right) => right.path.length - left.path.length
    ),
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

const readBody = (request: Request): Effect.Effect<string, BadRequest> =>
  readCapped(request.body, authorizeBodyLimit, {
    tooLarge: new BadRequest({
      field: undefined,
      reason: `The authorize request body is larger than ${authorizeBodyLimit} bytes. Send fewer files or smaller meta in one batch.`,
    }),
    unreadable: new BadRequest({
      field: undefined,
      reason: "The authorize request body could not be read. Send it again.",
    }),
  }).pipe(Effect.map((body) => new TextDecoder().decode(body)));

const issuePath = (path: StandardSchemaV1Issue["path"]): string =>
  (path ?? [])
    .map((segment) => {
      const key = Predicate.isPropertyKey(segment) ? segment : segment.key;

      return Predicate.isNumber(key) ? `[${key}]` : `.${String(key)}`;
    })
    .join("");

const parseWith = (
  standard: StandardSchemaV1,
  stage: "input" | "meta",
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
    const body = yield* Effect.fromResult(
      Result.mapError(
        decodeAuthorize(yield* readBody(request)),
        (problem) =>
          new BadRequest({
            field: problem.field ?? undefined,
            reason: problem.message,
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
        Option.match(route.definition.meta, {
          onNone: () => Effect.succeed<Json | undefined>({}),
          onSome: (schema) =>
            parseWith(schema, "meta", `files[${index}].meta`, file.meta),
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

    const returned = yield* invokeUser(
      "authorize",
      route.definition.authorize,
      {
        context: yield* context,
        files: declared,
        input,
        request,
      }
    );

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

    const store = storagePort(route.storage);

    const handlerTarget: UploadTarget = {
      kind: "handler",
      method: "PUT",
      url: `${new URL(request.url).pathname}?${routeParam}=${encodeURIComponent(route.name)}`,
    };

    const targetOf = (
      grant: Grant,
      expiresAt: number
    ): Effect.Effect<UploadTarget, StorageFailure> =>
      Option.match(store.presign, {
        onNone: () => Effect.succeed(handlerTarget),
        onSome: (presign) =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              presign(grant.key, {
                expiresIn: Math.floor((expiresAt - now) / 1000),
                size: grant.file.size,
                type: grant.file.type,
                uploadId: grant.id,
              })
            ),
            Effect.map(({ headers, url }): UploadTarget => ({
              headers,
              kind: "direct",
              method: "PUT",
              url,
            }))
          ),
      });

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
          target: Option.isSome(store.presign) ? "direct" : "handler",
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

        const { expiresAt, token } = yield* sealToken(router, grant);
        const target = yield* targetOf(grant, expiresAt);

        yield* claim(route, grant);

        return { id, target, token } satisfies AuthorizedFile;
      });

    return { files: yield* Effect.all(declared.map(grantFile)) };
  });
