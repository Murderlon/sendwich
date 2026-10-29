import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as Result from "effect/Result";

import type { FileRejection, RouteConfig } from "#protocol";

import type { UploadFailure } from "./failure.js";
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

export interface PreparedFile<Meta> {
  readonly id: string;
  readonly file: File;
  readonly meta: Partial<Meta>;
  readonly relativePath: string | null;
}

export interface Batch<Meta, Input> {
  readonly input: Input;
  readonly files: readonly PreparedFile<Meta>[];
}

export interface Strategy<Done, Meta, Input, Proof extends UploadProof> {
  readonly known: Option.Option<Policy>;
  readonly loadPolicy: Effect.Effect<Policy, UploadFailure<Proof>>;
  readonly prepare: (
    batch: Batch<Meta, Input>
  ) => Effect.Effect<
    ReadonlyMap<string, Plan<Done, Proof>>,
    UploadFailure<Proof>
  >;
}
