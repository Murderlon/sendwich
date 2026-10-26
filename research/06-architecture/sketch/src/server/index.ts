import type {
  Puppy,
  PuppyOptions,
  Router,
  AuthorizedRoute,
  RouteConfig,
  PublicAccess,
} from "./types.js";
export type { StandardSchemaV1 } from "./standard-schema.js";

export { PuppyError, RefError, AlreadyExists } from "./errors.js";
export { defineStorage } from "./storage.js";
export type { Storage, PutOptions, ObjectHead, ObjectBody, ByteRange } from "./storage.js";
export type { FilesApi, VerifiedFile, UploadBody } from "./files.js";
export type {
  Puppy,
  Router,
  Route,
  RouteContract,
  InferRoute,
  RouteConfig,
  PublicAccess,
  JsonSafe,
  UploadedFile,
  KeyFile,
} from "./types.js";

export function createPuppy<Context>(): <Data = { message: string }>(
  options: PuppyOptions<Data>,
) => Puppy<Context, Data> {
  // TODO Synchronous construction checks secret missing/UTF-8 length before returning p, not on first request.
  // TODO Capture runtime crypto only here, build resource-free layers, and immutable builders; no module-level host reads.
  // TODO p.route runs #protocol normalizeRestrictions synchronously and throws its message on failure (D4).
  throw new Error("not implemented");
}
export const publicAccess: PublicAccess = makePublicAccess();

function makePublicAccess(): PublicAccess {
  // TODO Return one marked function producing empty claims. Serving recognizes its identity, not arbitrary object results.
  throw new Error("not implemented");
}
export function routeConfig<C, R extends Readonly<Record<string, AuthorizedRoute>>, D>(
  router: Router<C, R, D>,
): RouteConfig<Router<C, R, D>> {
  // TODO Project precompiled restrictions only. Public serializable config deliberately excludes route hooks, schemas and storages.
  throw new Error("not implemented");
}
