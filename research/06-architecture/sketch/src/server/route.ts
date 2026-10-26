import type { Effect } from "effect";
import type { Json, RestrictionConfig } from "#protocol";
import type { StorageId, Grant } from "./domain.js";
import type {
  BadRequest,
  CoreError,
  HookFailed,
  HookRejected,
  PuppyError,
} from "./errors.js";
import type { CoreServices } from "./services.js";
import type { UploadedFile } from "./types.js";

export type HookError = HookRejected | HookFailed;
export interface CoreRoute {
  readonly name: string;
  readonly storageId: StorageId;
  readonly restrictions: RestrictionConfig;
  readonly decodeInput: (value: unknown) => Effect.Effect<Json, BadRequest>;
  readonly decodeMeta: (value: unknown) => Effect.Effect<Json, BadRequest>;
  readonly authorize: (
    request: Request,
    context: () => unknown | Promise<unknown>,
    input: Json,
    files: readonly Json[],
  ) => Effect.Effect<Json, HookError>;
  readonly key: (claims: Json, input: Json, file: Json) => Effect.Effect<string, HookError>;
  readonly onUploaded: (
    request: Request,
    grant: Grant,
    file: UploadedFile<Json>,
  ) => Effect.Effect<Json, HookError>;
  readonly onError: (
    error: PuppyError,
    grant: Grant,
    file: UploadedFile<Json>,
  ) => Effect.Effect<void, never>;
}
export interface CoreRouter {
  readonly routes: ReadonlyMap<string, CoreRoute>;
  readonly routeNames: ReadonlySet<string>;
  readonly defaultStorageId: StorageId;
  readonly formatError: (error: PuppyError) => Effect.Effect<Json, HookError>;
  readonly currentSecret: string;
  readonly verifySecrets: readonly string[];
  readonly corsOrigins: ReadonlySet<string>;
  readonly config: import("#protocol").RouteConfigJson;
  readonly configEtag: string;
  readonly tokenTtlMillis: number;
  readonly refTtlMillis: number;
}
export function compileRouter(value: unknown): CoreRouter {
  // TODO This synchronous startup boundary validates secret bytes >=32, reserved route names then/$*, limits and schemas.
  // TODO Route builder values are immutable, held in one private WeakMap. Only this file reads that representation.
  // TODO Compile each generic user hook into a type-erased checked closure before registry insertion.
  // TODO One audited boundary proves closure arguments were produced by its own schema and JSON parser.
  // TODO Store canonical route config and deterministic ETag together. No list of restrictions maintained elsewhere.
  // TODO Wrap publicAccess by identity, enforce every ordinary serve callback returns a boolean at its boundary.
  // TODO Restrictions arrive already normalized by p.route, which threw on any accept pattern outside the registry (D4).
  // TODO Two distinct storages with one id, or two storages with one mount, throw here naming both routes.
  throw new Error("not implemented");
}
export function authorizeBatch(
  router: CoreRouter,
  route: CoreRoute,
  request: Request,
  context: () => unknown | Promise<unknown>,
): Effect.Effect<import("#protocol").AuthorizeResponse, CoreError, CoreServices> {
  // TODO Origin policy and bounded JSON parse first; decode input/meta, then #protocol checkFile per file and maxFiles.
  // TODO Lazy context runs exactly once here, then authorize once for batch. Never in GET, PUT, or complete.
  // TODO Allocate id, take ext from the matched KnownType, call key, parse key, sign grant. Retain output meta in the grant.
  // TODO Claim receipt create-only before issuing the target; any unrelated receipt or preexisting object is a collision.
  // TODO Validate every file before authorizing any bytes. Issue target kind "handler" and sign it into the grant, so a
  // TODO later transport kind can never be swapped in by the client.
  throw new Error("not implemented");
}
