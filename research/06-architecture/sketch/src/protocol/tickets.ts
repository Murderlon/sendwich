import type { Json, ParseResult } from "./json.js";
import type { UploadTarget, WireFile } from "./wire.js";

export type TokenPayload = {
  readonly version: 1;
  readonly purpose: "upload";
  readonly route: string;
  readonly storageId: string;
  readonly id: string;
  readonly key: string;
  readonly file: WireFile & { readonly ext: string };
  readonly claims: Json;
  readonly input: Json;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly target: UploadTarget["kind"];
};
export type RefPayload = {
  readonly version: 1;
  readonly purpose: "ref";
  readonly route: string;
  readonly storageId: string;
  readonly id: string;
  readonly key: string;
  readonly claims: Json;
  readonly expiresAt: number;
};
export function parseTokenPayload(value: unknown): ParseResult<TokenPayload> {
  throw new Error("not implemented");
}
export function parseRefPayload(value: unknown): ParseResult<RefPayload> {
  throw new Error("not implemented");
}
