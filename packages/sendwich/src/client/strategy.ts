import type * as Effect from "effect/Effect";

import type { Restrictions } from "#protocol";

import type { UploadFailure } from "./failure.js";

export interface Report {
  readonly loaded: (loaded: number) => void;
  readonly resumed: (offset: number) => void;
}

export interface Plan<Done> {
  readonly run: (report: Report) => Effect.Effect<Done, UploadFailure>;
}

export interface PreparedFile<Meta> {
  readonly id: string;
  readonly file: File;
  readonly relativePath: string | null;
  readonly meta: Partial<Meta>;
}

export interface Batch<Meta, Input> {
  readonly input: Input;
  readonly files: readonly PreparedFile<Meta>[];
}

export interface Strategy<Done, Meta, Input> {
  readonly restrictions: Restrictions;
  readonly resumable: boolean;
  readonly prepare: (
    batch: Batch<Meta, Input>
  ) => Effect.Effect<ReadonlyMap<string, Plan<Done>>, UploadFailure>;
  readonly release?: (file: PreparedFile<Meta>) => Effect.Effect<void>;
}
