import type {
  Accept,
  DefaultErrorData,
  JsonSafe,
  RestrictionConfig,
  Size,
} from "#protocol";

import type { PuppyError } from "./errors.js";
import type { StandardSchemaV1 } from "./standard-schema.js";
import type { Storage } from "./storage.js";

export type { JsonSafe } from "#protocol";

export type MaybePromise<A> = A | Promise<A>;

export type SchemaInput<S> =
  S extends StandardSchemaV1<infer I, unknown> ? I : undefined;

export type SchemaOutput<S> =
  S extends StandardSchemaV1<unknown, infer O> ? O : undefined;

export type SchemaMeta<S> =
  S extends StandardSchemaV1<unknown, infer O> ? O : EmptyRecord;

export type CheckedSchema<S> =
  S extends StandardSchemaV1<infer I, infer O>
    ? StandardSchemaV1<I, O & JsonSafe<O>>
    : S;

export interface RouteOptions {
  readonly accept: Accept;
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly storage?: Storage;
  readonly input?: StandardSchemaV1;
  readonly fileMeta?: StandardSchemaV1;
}

export interface DeclaredFile<Meta> {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly meta: Meta;
  readonly relativePath: string | null;
}

export interface KeyFile<Meta> extends DeclaredFile<Meta> {
  readonly id: string;
  readonly ext: string;
}

export interface UploadedFile<Meta> extends Omit<
  KeyFile<Meta>,
  "relativePath"
> {
  readonly key: string;
  readonly url: string | null;
}

export interface HookArgs<Input, Meta, Claims> {
  readonly claims: Claims;
  readonly input: Input;
  readonly file: UploadedFile<Meta>;
}

export interface RouteContract {
  readonly inputIn: unknown;
  readonly inputOut: unknown;
  readonly metaIn: unknown;
  readonly metaOut: unknown;
  readonly claims: unknown;
  readonly result: unknown;
}

export declare const authorized: unique symbol;

export declare const routeTypes: unique symbol;

declare const publicAccessTag: unique symbol;

export type EmptyRecord = Readonly<Record<string, never>>;

export interface PublicAccess {
  (): EmptyRecord;
  readonly [publicAccessTag]: true;
}

// SAFETY: the publicAccess brand is type-only; core recognizes this function by identity.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the brand exists only in the type system, so no runtime value can carry it
export const publicAccess = Object.freeze(() => ({})) as PublicAccess;

export interface AuthorizedRoute {
  readonly [authorized]: true;
}

export type InferRoute<R> = R extends {
  readonly [routeTypes]: infer T extends RouteContract;
}
  ? T
  : never;

// oxlint-disable-next-line typescript/no-invalid-void-type -- a hook with no return statement infers void, which the research maps to a null result
export type NormalizeResult<R> = R extends void ? null : R;

export interface RouteBuilder<Ctx, InputIn, Input, MetaIn, Meta> {
  readonly authorize: <Claims>(
    fn: (args: {
      readonly ctx: Ctx;
      readonly request: Request;
      readonly input: Input;
      readonly files: readonly DeclaredFile<Meta>[];
    }) => MaybePromise<Claims & JsonSafe<Claims>>
  ) => Route<
    Ctx,
    {
      inputIn: InputIn;
      inputOut: Input;
      metaIn: MetaIn;
      metaOut: Meta;
      claims: Claims;
      result: null;
    }
  >;
}

export interface Route<Ctx, T extends RouteContract> extends AuthorizedRoute {
  readonly [routeTypes]: T;
  readonly key: (
    fn: (args: {
      readonly claims: T["claims"];
      readonly input: T["inputOut"];
      readonly file: KeyFile<T["metaOut"]>;
    }) => string
  ) => Route<Ctx, T>;
  readonly onUploaded: <Result>(
    fn: (
      args: HookArgs<T["inputOut"], T["metaOut"], T["claims"]> & {
        readonly request: Request;
      }
    ) => MaybePromise<
      // oxlint-disable-next-line typescript/no-invalid-void-type -- a hook with no return statement infers void and skips the JSON check
      Result & (Result extends void ? unknown : JsonSafe<Result>)
    >
  ) => Route<Ctx, Omit<T, "result"> & { result: NormalizeResult<Result> }>;
  readonly onError: (
    fn: (
      args: HookArgs<T["inputOut"], T["metaOut"], T["claims"]> & {
        readonly error: PuppyError;
      }
    ) => MaybePromise<void>
  ) => Route<Ctx, T>;
}

export type RouteMap = Readonly<Record<string, AuthorizedRoute>>;

export type UploadBody =
  | ReadableStream<Uint8Array>
  | Blob
  | Uint8Array
  | Response;

export type FormValue = Exclude<ReturnType<FormData["get"]>, null>;

export type UrlExpiry = number | `${number}${"s" | "m" | "h" | "d"}`;

export interface StoredFile {
  readonly key: string;
  readonly url: string | null;
  readonly size: number;
  readonly type: string;
}

export interface VerifiedFile<Claims> extends StoredFile {
  readonly id: string;
  readonly claims: Claims;
  readonly delete: () => Promise<void>;
}

export interface FilesApi<Claims> {
  readonly put: (
    key: string,
    body: UploadBody,
    options: { readonly type: string }
  ) => Promise<StoredFile>;
  readonly url: (
    key: string,
    options?: { readonly expiresIn?: UrlExpiry }
  ) => Promise<string | null>;
  readonly head: (
    key: string
  ) => Promise<{ readonly size: number; readonly type: string } | null>;
  readonly delete: (key: string) => Promise<void>;
  readonly verify: (value: FormValue | null) => Promise<VerifiedFile<Claims>>;
  readonly verifyAll: (
    values: readonly FormValue[],
    options: { readonly min?: number; readonly max?: number }
  ) => Promise<readonly VerifiedFile<Claims>[]>;
}

export interface FetchOptions<Ctx> {
  readonly context: () => MaybePromise<Ctx>;
}

export type ServeRule<Ctx, Claims> =
  | PublicAccess
  | ((args: {
      readonly ctx: Ctx;
      readonly claims: Claims;
    }) => MaybePromise<boolean>);

export interface ServeOptions<
  Ctx,
  Routes extends RouteMap,
> extends FetchOptions<Ctx> {
  readonly authorize: {
    readonly [K in keyof Routes]?: ServeRule<
      Ctx,
      InferRoute<Routes[K]>["claims"]
    >;
  };
}

export interface Router<Ctx, Routes extends RouteMap, Data> {
  readonly $types?: {
    readonly context: Ctx;
    readonly routes: { readonly [K in keyof Routes]: InferRoute<Routes[K]> };
    readonly errorData: Data;
  };
  readonly fetch: (
    request: Request,
    options: FetchOptions<Ctx>
  ) => Promise<Response>;
  readonly files: {
    readonly [K in keyof Routes]: FilesApi<InferRoute<Routes[K]>["claims"]>;
  };
  readonly serve: (
    request: Request,
    options: ServeOptions<Ctx, Routes>
  ) => Promise<Response>;
}

export type RouteConfig<R> =
  R extends Router<infer _C, infer Routes, infer _D>
    ? { readonly [K in keyof Routes]: RestrictionConfig }
    : never;

export interface Puppy<Ctx, Data> {
  readonly route: <const C extends RouteOptions>(
    config: C & {
      input?: CheckedSchema<C["input"]>;
      fileMeta?: CheckedSchema<C["fileMeta"]>;
    }
  ) => RouteBuilder<
    Ctx,
    SchemaInput<C["input"]>,
    SchemaOutput<C["input"]>,
    SchemaInput<C["fileMeta"]>,
    SchemaMeta<C["fileMeta"]>
  >;
  readonly router: <const Routes extends RouteMap>(
    routes: Routes
  ) => Router<Ctx, Routes, Data>;
}

export interface PuppyOptions<Data = DefaultErrorData> {
  readonly storage: Storage;
  readonly secret: string | readonly [string, ...string[]] | undefined;
  readonly cors?: { readonly origins: readonly string[] };
  readonly formatError?: (args: {
    readonly error: PuppyError;
  }) => Data & JsonSafe<Data>;
}
