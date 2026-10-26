import type { Accept, JsonSafe, RestrictionConfig, Size } from "#protocol";
import type { PuppyError } from "./errors.js";
import type { FilesApi } from "./files.js";
import type { StandardSchemaV1 } from "./standard-schema.js";
import type { Storage } from "./storage.js";

export type { JsonSafe } from "#protocol";
export type MaybePromise<A> = A | Promise<A>;
export type SchemaInput<S> = S extends StandardSchemaV1<infer I, unknown> ? I : undefined;
export type SchemaOutput<S> = S extends StandardSchemaV1<unknown, infer O> ? O : undefined;
export type SchemaMeta<S> = S extends StandardSchemaV1<unknown, infer O> ? O : Record<never, never>;
export type CheckedSchema<S> =
  S extends StandardSchemaV1<infer I, infer O> ? StandardSchemaV1<I, O & JsonSafe<O>> : S;
export type RouteOptions = {
  readonly accept: Accept;
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly storage?: Storage;
  readonly input?: StandardSchemaV1;
  readonly fileMeta?: StandardSchemaV1;
};
export type DeclaredFile<Meta> = {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly meta: Meta;
  readonly relativePath: string | null;
};
export type KeyFile<Meta> = DeclaredFile<Meta> & { readonly id: string; readonly ext: string };
export type UploadedFile<Meta> = Omit<KeyFile<Meta>, "relativePath"> & {
  readonly key: string;
  readonly url: string | null;
};
export type HookArgs<Input, Meta, Claims> = {
  readonly claims: Claims;
  readonly input: Input;
  readonly file: UploadedFile<Meta>;
};
export type RouteContract = {
  readonly inputIn: unknown;
  readonly inputOut: unknown;
  readonly metaIn: unknown;
  readonly metaOut: unknown;
  readonly claims: unknown;
  readonly result: unknown;
};
declare const authorized: unique symbol;
declare const routeTypes: unique symbol;
declare const publicAccessTag: unique symbol;
export interface PublicAccess {
  (): Record<never, never>;
  readonly [publicAccessTag]: true;
}
export interface AuthorizedRoute {
  readonly [authorized]: true;
}
export type InferRoute<R> = R extends { readonly [routeTypes]: infer T extends RouteContract }
  ? T
  : never;
export interface RouteBuilder<Ctx, InputIn, Input, MetaIn, Meta> {
  authorize<Claims>(
    fn: (args: {
      ctx: Ctx;
      request: Request;
      input: Input;
      files: readonly DeclaredFile<Meta>[];
    }) => MaybePromise<Claims & JsonSafe<Claims>>,
  ): Route<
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
export type NormalizeResult<R> = R extends void ? null : R;
export interface Route<Ctx, T extends RouteContract> extends AuthorizedRoute {
  readonly [routeTypes]: T;
  key(
    fn: (args: {
      claims: T["claims"];
      input: T["inputOut"];
      file: KeyFile<T["metaOut"]>;
    }) => string,
  ): Route<Ctx, T>;
  onUploaded<Result>(
    fn: (
      args: HookArgs<T["inputOut"], T["metaOut"], T["claims"]> & { request: Request },
    ) => MaybePromise<Result & (Result extends void ? unknown : JsonSafe<Result>)>,
  ): Route<Ctx, Omit<T, "result"> & { result: NormalizeResult<Result> }>;
  onError(
    fn: (
      args: HookArgs<T["inputOut"], T["metaOut"], T["claims"]> & { error: PuppyError },
    ) => MaybePromise<void>,
  ): Route<Ctx, T>;
}
export interface ServeOptions<Ctx, Routes extends Readonly<Record<string, AuthorizedRoute>>> {
  readonly context: () => MaybePromise<Ctx>;
  readonly authorize: {
    readonly [K in keyof Routes]?:
      | ((args: { ctx: Ctx; claims: InferRoute<Routes[K]>["claims"] }) => MaybePromise<boolean>)
      | PublicAccess;
  };
}
export interface Router<Ctx, Routes extends Readonly<Record<string, AuthorizedRoute>>, Data> {
  readonly $types?: {
    readonly routes: { readonly [K in keyof Routes]: InferRoute<Routes[K]> };
    readonly errorData: Data;
  };
  readonly files: { readonly [K in keyof Routes]: FilesApi<InferRoute<Routes[K]>["claims"]> };
  fetch(request: Request, options: { context: () => MaybePromise<Ctx> }): Promise<Response>;
  serve(request: Request, options: ServeOptions<Ctx, Routes>): Promise<Response>;
}
export type RouteConfig<R> =
  R extends Router<infer _C, infer Routes, infer _D>
    ? { readonly [K in keyof Routes]: RestrictionConfig }
    : never;
export interface Puppy<Ctx, Data> {
  route<const C extends RouteOptions>(
    config: C & { input?: CheckedSchema<C["input"]>; fileMeta?: CheckedSchema<C["fileMeta"]> },
  ): RouteBuilder<
    Ctx,
    SchemaInput<C["input"]>,
    SchemaOutput<C["input"]>,
    SchemaInput<C["fileMeta"]>,
    SchemaMeta<C["fileMeta"]>
  >;
  router<const Routes extends Readonly<Record<string, AuthorizedRoute>>>(
    routes: Routes,
  ): Router<Ctx, Routes, Data>;
}
export type PuppyOptions<Data> = {
  readonly storage: Storage;
  readonly secret: string | readonly [string, ...string[]] | undefined;
  readonly cors?: { readonly origins: readonly string[] };
  readonly formatError?: (args: { error: PuppyError }) => Data & JsonSafe<Data>;
};
