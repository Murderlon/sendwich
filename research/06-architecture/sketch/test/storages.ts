import type { Storage } from "puppy/server";

export function memoryStorage(options?: { readonly mount?: string }): Storage {
  // TODO Implement with defineStorage, no private server imports, per-key create-only and atomic bytes plus uploadId.
  // TODO Buffer privately until EOF, then one synchronous Map commit after the final abort and ifAbsent checks.
  // TODO Every commit is visible to the next read at once, which satisfies the D5 read-after-write clause.
  throw new Error("not implemented");
}

export function fsStorage(options: {
  readonly directory: string;
  readonly publicUrl?: string;
  readonly id?: string;
}): Storage {
  // TODO defineStorage({ id: options.id ?? `fs:${directory}`, mount, ... }). D2: mount is publicUrl when it is a
  // TODO root-relative path ("/files"), and url(key) is `${publicUrl}/${encoded key}`: one value, two derived uses.
  // TODO An absolute publicUrl (a CDN) yields no mount, because puppy does not serve those bytes.
  // TODO Create-only through an exclusive temp file plus link-no-replace; uploadId in a sidecar written before the link.
  throw new Error("not implemented");
}
