export type ObjectHead = {
  readonly size: number;
  readonly type: string;
  readonly uploadId: string | null;
};
export type ObjectBody = {
  readonly body: ReadableStream<Uint8Array>;
  readonly size: number;
  readonly type: string;
};
export type ByteRange = { readonly start: number; readonly end?: number };
export type PutOptions = {
  readonly size: number;
  readonly type: string;
  readonly signal: AbortSignal;
  readonly ifAbsent: boolean;
  readonly uploadId: string;
};
export interface Storage {
  readonly id: string;
  readonly mount?: string;
  put(key: string, body: ReadableStream<Uint8Array>, options: PutOptions): Promise<void>;
  get(key: string, options?: { readonly range?: ByteRange }): Promise<ObjectBody | null>;
  head(key: string): Promise<ObjectHead | null>;
  delete(key: string): Promise<void>;
  url(key: string, options?: { readonly expiresIn?: number }): Promise<string | null>;
}
export function defineStorage<const S extends Storage>(storage: S): S {
  // TODO Synchronous boundary validation of stable nonempty id and callable methods; behavior proven by adapter conformance tests.
  // TODO D2: optional mount is the URL path router.serve answers for this storage. It must start with "/", have no
  // TODO trailing "/", no query or fragment. fsStorage derives it from a root-relative publicUrl; absent means never served.
  // TODO D5: successful creates and AlreadyExists outcomes are visible to every later read from any worker.
  // TODO presign is post-MVP. Adding it later as an optional member is additive, so the MVP contract leaves it out.
  // TODO Create-only and atomic durable publication of bytes plus uploadId are required semantics, not simulated by head-then-put.
  throw new Error("not implemented");
}
