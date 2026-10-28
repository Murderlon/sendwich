import type {
  Accept,
  DefaultErrorData,
  JsonSafe,
  RouteConfig,
  Size,
} from "#protocol";

import type { PuppyError } from "./errors.js";
import type { StandardSchemaV1 } from "./standard-schema.js";
import type { Storage } from "./storage.js";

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

export declare const routeTypes: unique symbol;

export type EmptyRecord = Readonly<Record<string, never>>;

export type InferRoute<R> = R extends {
  readonly [routeTypes]: infer T extends RouteContract;
}
  ? T
  : never;

// oxlint-disable-next-line typescript/no-invalid-void-type -- a hook with no return statement infers void, which the research maps to a null result
export type NormalizeResult<R> = R extends void ? null : R;

type JsonReturn<R> =
  R extends PromiseLike<infer A> ? PromiseLike<JsonSafe<A>> : JsonSafe<R>;

type ResultReturn<R> =
  R extends PromiseLike<infer A>
    ? // oxlint-disable-next-line typescript/no-invalid-void-type -- a hook with no return statement infers void and skips the JSON check
      PromiseLike<A extends void ? unknown : JsonSafe<A>>
    : // oxlint-disable-next-line typescript/no-invalid-void-type -- a hook with no return statement infers void and skips the JSON check
      R extends void
      ? unknown
      : JsonSafe<R>;

export type ReadRule<Context, Claims> =
  | "public"
  | ((args: {
      readonly context: Context;
      readonly claims: Claims;
    }) => MaybePromise<boolean>);

export interface RouteDefinition<
  Context,
  InputSchema,
  MetaSchema,
  Returned,
  Result,
> {
  readonly accept: Accept;
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly storage?: Storage;
  readonly input?: InputSchema & CheckedSchema<InputSchema>;
  readonly meta?: MetaSchema & CheckedSchema<MetaSchema>;
  readonly authorize: (args: {
    readonly context: Context;
    readonly request: Request;
    readonly input: SchemaOutput<InputSchema>;
    readonly files: readonly DeclaredFile<SchemaMeta<MetaSchema>>[];
  }) => Returned & NoInfer<JsonReturn<Returned>>;
  readonly read?: ReadRule<Context, Awaited<Returned>>;
  readonly key?: (args: {
    readonly claims: Awaited<Returned>;
    readonly input: SchemaOutput<InputSchema>;
    readonly file: KeyFile<SchemaMeta<MetaSchema>>;
  }) => string;
  readonly onUploaded?: (
    args: HookArgs<
      SchemaOutput<InputSchema>,
      SchemaMeta<MetaSchema>,
      Awaited<Returned>
    > & { readonly request: Request }
  ) => Result & NoInfer<ResultReturn<Result>>;
  readonly onError?: (
    args: HookArgs<
      SchemaOutput<InputSchema>,
      SchemaMeta<MetaSchema>,
      Awaited<Returned>
    > & { readonly error: PuppyError }
  ) => MaybePromise<void>;
}

export interface Route<T extends RouteContract> {
  readonly [routeTypes]: T;
}

export type RouteMap = Readonly<Record<string, Route<RouteContract>>>;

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

export interface FetchOptions<Context> {
  readonly context: () => MaybePromise<Context>;
}

export interface Router<Context, Routes extends RouteMap> {
  readonly $types?: {
    readonly context: Context;
    readonly routes: { readonly [K in keyof Routes]: InferRoute<Routes[K]> };
  };
  readonly fetch: (
    request: Request,
    options: FetchOptions<Context>
  ) => Promise<Response>;
  readonly files: {
    readonly [K in keyof Routes]: FilesApi<InferRoute<Routes[K]>["claims"]>;
  };
}

export type RouterConfig<R> =
  R extends Router<infer _C, infer Routes>
    ? { readonly [K in keyof Routes]: RouteConfig }
    : never;

export interface Puppy<Context> {
  readonly route: <
    Returned,
    Result = void,
    InputSchema extends StandardSchemaV1 | undefined = undefined,
    MetaSchema extends StandardSchemaV1 | undefined = undefined,
  >(
    definition: RouteDefinition<
      Context,
      InputSchema,
      MetaSchema,
      Returned,
      Result
    >
  ) => Route<
    NoInfer<{
      inputIn: SchemaInput<InputSchema>;
      inputOut: SchemaOutput<InputSchema>;
      metaIn: SchemaInput<MetaSchema>;
      metaOut: SchemaMeta<MetaSchema>;
      claims: Awaited<Returned>;
      result: NormalizeResult<Awaited<Result>>;
    }>
  >;
  readonly router: <const Routes extends RouteMap>(
    routes: Routes
  ) => Router<Context, Routes>;
}

// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- apps declare errorData on Register through module augmentation
export interface Register {}

export type ErrorData = Register extends { readonly errorData: infer Data }
  ? Data
  : DefaultErrorData;

export interface PuppyOptions {
  readonly storage: Storage;
  readonly secret: string | readonly [string, ...string[]] | undefined;
  readonly cors?: { readonly origins: readonly string[] };
  readonly formatError?: (args: {
    readonly error: PuppyError;
  }) => ErrorData & JsonSafe<ErrorData>;
}
