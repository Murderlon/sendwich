import type { FileClaim, RouteTypes, Size } from "#protocol/types";

import type { StandardSchemaV1 } from "./standard-schema.js";

export interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly type: string;
}

export interface VerifiedUpload<Meta = undefined> extends StoredObject {
  readonly meta: Meta;
}

export interface S3Keys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}

export interface S3Bucket {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: S3Keys | (() => S3Keys | Promise<S3Keys>);
}

export interface ClaimedFile<Meta = undefined> extends FileClaim {
  readonly relativePath: string | null;
  readonly meta: Meta;
}

export interface UploadBatch<Input, Meta = undefined> {
  readonly files: readonly ClaimedFile<Meta>[];
  readonly input: Input;
  readonly request: Request;
}

export type Authorization<Meta = undefined> =
  | {
      readonly key: (file: ClaimedFile<Meta>) => string;
      readonly owner: string;
      readonly deny?: never;
    }
  | { readonly deny: string; readonly key?: never; readonly owner?: never };

export type ReadUrl = (
  key: string,
  options?: { readonly expiresIn?: number | undefined }
) => Promise<string>;

export interface Uploaded<Meta = undefined> {
  readonly object: StoredObject;
  readonly owner: string;
  readonly request: Request;
  readonly url: ReadUrl;
  readonly meta: Meta;
}

export interface S3HandlerOptions<
  Input,
  Context,
  Data = never,
  Sent = Input,
  Meta = undefined,
  SentMeta = never,
> {
  readonly name: string;
  readonly accept?: readonly string[];
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly bucket: S3Bucket;
  readonly secret: string;
  readonly input?: StandardSchemaV1<Sent, Input>;
  readonly meta?: StandardSchemaV1<SentMeta, Meta>;
  readonly authorize: (
    batch: UploadBatch<Input, Meta>,
    context: Context
  ) => Authorization<Meta> | Promise<Authorization<Meta>>;
  readonly onUploaded?: (
    uploaded: Uploaded<Meta>,
    context: Context
  ) => Data | Promise<Data>;
}

export type ContextArgument<Context> = undefined extends Context
  ? [context?: Context]
  : [context: Context];

export interface S3Handler<
  Context,
  Input = undefined,
  Data = never,
  SentMeta = never,
  Meta = undefined,
> extends RouteTypes<Input, Data, SentMeta> {
  (request: Request, ...context: ContextArgument<Context>): Promise<Response>;
  readonly verify: (
    token: string,
    check: { readonly owner: string }
  ) => Promise<VerifiedUpload<Meta>>;
  readonly url: ReadUrl;
}

export interface NodeRequest extends AsyncIterable<Uint8Array> {
  readonly method?: string | undefined;
  readonly url?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly headers: Readonly<
    Record<string, string | readonly string[] | undefined>
  >;
  readonly socket?: object | undefined;
  readonly readableEnded?: boolean | undefined;
  readonly body?: unknown;
}

export interface NodeResponse {
  readonly headersSent: boolean;
  readonly writeHead: (
    status: number,
    headers: Readonly<Record<string, string | string[]>>
  ) => void;
  readonly end: (body?: Uint8Array) => void;
}

export interface NodeHandlerOptions<Context, Incoming extends NodeRequest> {
  readonly context: (incoming: Incoming) => Context | Promise<Context>;
  readonly onError?: (cause: unknown) => void;
}

export type NodeHandlerArguments<
  Context,
  Incoming extends NodeRequest,
> = undefined extends Context
  ? [options?: Partial<NodeHandlerOptions<Context, Incoming>>]
  : [options: NodeHandlerOptions<Context, Incoming>];

export type NodeListener<Incoming extends NodeRequest = NodeRequest> = (
  incoming: Incoming,
  outgoing: NodeResponse,
  next?: (cause: unknown) => void
) => void;
