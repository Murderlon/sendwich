import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Result from "effect/Result";

import type { FileRejection, Json, RouteConfig } from "#protocol";

import type { UploadFailure } from "./failure.js";
import type { Meta } from "./lifecycle.js";
import type { Identity, UploadProof } from "./types.js";

export interface Policy {
  readonly config: RouteConfig;
  readonly check: (file: File) => Result.Result<void, FileRejection>;
}

export type Completion<Done, Proof extends UploadProof> = Identity<Proof> & {
  readonly result: Done;
};

export interface Plan<Done, Proof extends UploadProof> {
  readonly run: (
    onLoaded: (loaded: number) => void
  ) => Effect.Effect<Completion<Done, Proof>, UploadFailure<Proof>>;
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

export interface Strategy<Done, Proof extends UploadProof> {
  readonly known: Option.Option<Policy>;
  readonly loadPolicy: Effect.Effect<Policy, UploadFailure<Proof>>;
  readonly prepare: (
    batch: Batch
  ) => Effect.Effect<
    ReadonlyMap<string, Plan<Done, Proof>>,
    UploadFailure<Proof>
  >;
}
