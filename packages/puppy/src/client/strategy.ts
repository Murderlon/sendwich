import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Result from "effect/Result";

import type { FileRejection, Json, RouteConfig } from "#protocol";

import type { UploadFailure } from "./failure.js";
import type { Meta } from "./lifecycle.js";

export interface Policy {
  readonly config: RouteConfig;
  readonly check: (file: File) => Result.Result<void, FileRejection>;
}

export interface Completion {
  readonly key: string;
  readonly ref: string;
  readonly url: string | null;
  readonly result: Json;
}

export interface Plan {
  readonly run: (
    onLoaded: (loaded: number) => void
  ) => Effect.Effect<Completion, UploadFailure>;
}

export interface PreparedFile {
  readonly id: string;
  readonly file: File;
  readonly meta: Partial<Meta>;
  readonly relativePath: string | null;
}

export interface Batch {
  readonly input: Json | undefined;
  readonly files: readonly PreparedFile[];
}

export interface Strategy {
  readonly known: Option.Option<Policy>;
  readonly loadPolicy: Effect.Effect<Policy, UploadFailure>;
  readonly prepare: (
    batch: Batch
  ) => Effect.Effect<ReadonlyMap<string, Plan>, UploadFailure>;
}
