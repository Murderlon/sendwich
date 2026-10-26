import type { Json, ParseResult } from "./json.js";
import type { RestrictionConfig } from "./restrictions.js";

export const routeParam = "route";
export const tokenHeader = "x-puppy-token";

export type WireFile = {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly relativePath: string | null;
  readonly meta: Json;
};
export type AuthorizeRequest = { readonly input?: Json; readonly files: readonly WireFile[] };
export type UploadTarget = { readonly kind: "handler"; readonly url: string; readonly method: "PUT" };
export type AuthorizeResponse = {
  readonly files: readonly {
    readonly id: string;
    readonly token: string;
    readonly target: UploadTarget;
  }[];
};
export type CompletedResponse<Result = Json> = {
  readonly id: string;
  readonly key: string;
  readonly url: string | null;
  readonly ref: string;
  readonly result: Result;
};
export type RouteConfigJson = Readonly<Record<string, RestrictionConfig>>;

export function parseAuthorize(value: unknown): ParseResult<AuthorizeRequest> {
  // TODO Parse JSON structure and bounds before Standard Schema. No schema or storage object crosses this entry.
  throw new Error("not implemented");
}
