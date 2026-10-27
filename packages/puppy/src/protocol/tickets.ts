import * as Schema from "effect/Schema";

import { nonNegativeInt } from "./decode.js";
import type { Json } from "./json.js";
import { json } from "./json.js";
import type { KnownTypeName } from "./mime.js";
import { knownTypeName } from "./mime.js";
import type { UploadTarget, WireFile } from "./wire.js";
import { uploadTarget, wireFileFields } from "./wire.js";

export interface TokenFile extends Omit<WireFile, "type"> {
  readonly type: KnownTypeName;
  readonly ext: string;
}

export interface TokenPayload {
  readonly version: 1;
  readonly purpose: "upload";
  readonly route: string;
  readonly storageId: string;
  readonly id: string;
  readonly key: string;
  readonly file: TokenFile;
  readonly claims: Json;
  readonly input?: Json;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly target: UploadTarget["kind"];
}

export interface RefPayload {
  readonly version: 1;
  readonly purpose: "ref";
  readonly route: string;
  readonly storageId: string;
  readonly id: string;
  readonly key: string;
  readonly claims: Json;
  readonly expiresAt: number;
}

export const tokenPayload = Schema.Struct({
  claims: json,
  expiresAt: nonNegativeInt,
  file: Schema.Struct({
    ...wireFileFields,
    ext: Schema.String,
    type: knownTypeName,
  }),
  id: Schema.String,
  input: Schema.optionalKey(json),
  issuedAt: nonNegativeInt,
  key: Schema.String,
  purpose: Schema.Literal("upload"),
  route: Schema.String,
  storageId: Schema.String,
  target: uploadTarget.fields.kind,
  version: Schema.Literal(1),
}) satisfies Schema.Codec<TokenPayload>;

export const refPayload = Schema.Struct({
  claims: json,
  expiresAt: nonNegativeInt,
  id: Schema.String,
  key: Schema.String,
  purpose: Schema.Literal("ref"),
  route: Schema.String,
  storageId: Schema.String,
  version: Schema.Literal(1),
}) satisfies Schema.Codec<RefPayload>;
