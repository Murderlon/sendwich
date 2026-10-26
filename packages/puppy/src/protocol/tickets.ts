import type { Decoder, Json } from "./json.js";
import { anyJson, count, fields, literal, optional, text } from "./json.js";
import type { UploadTarget, WireFile } from "./wire.js";
import { uploadTargetKind, wireFile } from "./wire.js";

export interface TokenFile extends WireFile {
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
  readonly input?: Json | undefined;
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

const tokenFile: Decoder<TokenFile> = (value, field) => ({
  ...wireFile(value, field),
  ext: fields((read) => read("ext", text))(value, field),
});

export const tokenPayload: Decoder<TokenPayload> = fields((read) => ({
  claims: read("claims", anyJson),
  expiresAt: read("expiresAt", count),
  file: read("file", tokenFile),
  id: read("id", text),
  input: read("input", optional(anyJson)),
  issuedAt: read("issuedAt", count),
  key: read("key", text),
  purpose: read("purpose", literal("upload")),
  route: read("route", text),
  storageId: read("storageId", text),
  target: read("target", uploadTargetKind),
  version: read("version", literal(1)),
}));

export const refPayload: Decoder<RefPayload> = fields((read) => ({
  claims: read("claims", anyJson),
  expiresAt: read("expiresAt", count),
  id: read("id", text),
  key: read("key", text),
  purpose: read("purpose", literal("ref")),
  route: read("route", text),
  storageId: read("storageId", text),
  version: read("version", literal(1)),
}));
