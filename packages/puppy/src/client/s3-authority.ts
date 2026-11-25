import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import { requestOf } from "#protocol";
import type { S3Request } from "#protocol/types";

import type { UploadFailure } from "./failure.js";
import type { PreparedFile } from "./strategy.js";
import type { Reply } from "./transport.js";
import type { S3UploadContext } from "./types.js";

export type S3Context<Meta, Input> = Omit<
  S3UploadContext<Meta, Input>,
  "signal"
>;

export type SignedOperation = Exclude<
  S3Request,
  { readonly operation: "createMultipartUpload" }
>;

export interface SignedRequest {
  readonly url: URL;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface Sent {
  readonly reply: Reply;
  readonly url: URL;
}

export interface Target<Token> {
  readonly key: string;
  readonly partSize: number;
  readonly token: Token;
  readonly confirm: (
    forget: Effect.Effect<void>
  ) => Effect.Effect<unknown, UploadFailure>;
}

export interface Signing<Meta, Input> {
  readonly context: S3Context<Meta, Input>;
  readonly forget: Effect.Effect<void>;
}

export interface Opening<Meta, Input, Token> extends Signing<Meta, Input> {
  readonly target: Target<Token>;
  readonly toS3: (
    request: S3Request,
    signed: SignedRequest
  ) => Effect.Effect<Sent, UploadFailure>;
}

export interface Begun<Token> {
  readonly uploadId: string;
  readonly token: Token;
}

export interface Authority<Meta, Input, Token> {
  readonly signer: string;
  readonly signProblem: (
    request: S3Request
  ) => (detail: string) => UploadFailure;
  readonly targets: (
    input: Input,
    files: readonly PreparedFile<Meta>[],
    known: (prepared: PreparedFile<Meta>) => Option.Option<Target<Token>>
  ) => Effect.Effect<
    readonly (readonly [PreparedFile<Meta>, Target<Token>])[],
    UploadFailure
  >;
  readonly target: (
    input: Input,
    prepared: PreparedFile<Meta>
  ) => Effect.Effect<Target<Token>, UploadFailure>;
  readonly open: (
    opening: Opening<Meta, Input, Token>
  ) => Effect.Effect<Begun<Token>, UploadFailure>;
  readonly sign: (
    request: SignedOperation,
    token: Token,
    signing: Signing<Meta, Input>
  ) => Effect.Effect<SignedRequest, UploadFailure>;
}

export const phraseOf = (request: S3Request) => {
  const { method, query } = requestOf(request);
  const names = Object.keys(query);

  const inQuery =
    names.length === 0 ? "" : ` with ${names.join(" and ")} in the query`;

  return `a ${method} of the key${inQuery}`;
};

export const signsWith = (signer: string) => (request: S3Request) =>
  `${signer} signs ${request.operation} (${phraseOf(request)})`;
