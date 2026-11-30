export type SizeUnit = "B" | "KB" | "MB" | "GB" | "KiB" | "MiB" | "GiB";

type Fraction = `${"" | "0" | "00"}${bigint}`;

export type Size =
  | number
  | `${bigint}${SizeUnit}`
  | `${bigint}.${Fraction}${SizeUnit}`;

export interface FileClaim {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

export type S3Request =
  | {
      readonly operation: "putObject";
      readonly key: string;
      readonly contentType: string;
    }
  | {
      readonly operation: "createMultipartUpload";
      readonly key: string;
      readonly contentType: string;
    }
  | {
      readonly operation: "uploadPart";
      readonly key: string;
      readonly uploadId: string;
      readonly partNumber: number;
    }
  | {
      readonly operation: "completeMultipartUpload";
      readonly key: string;
      readonly uploadId: string;
    }
  | {
      readonly operation: "abortMultipartUpload";
      readonly key: string;
      readonly uploadId: string;
    };

export interface RouteTypes<Input, Data, Meta = never> {
  readonly "~sendwich"?: {
    readonly input: Input;
    readonly data: Data;
    readonly meta: Meta;
  };
}

export type Json = null | number | boolean | string | JsonArray | JsonObject;

export type JsonArray = readonly Json[];

export interface JsonObject {
  readonly [key: string]: Json;
}

export interface Issue {
  readonly message: string;
  readonly path: readonly (string | number)[];
}

export interface ClaimRequest {
  readonly meta?: Json;
  readonly name: string;
  readonly relativePath: string | null;
  readonly size: number;
  readonly type: string;
}

export interface StartRequest {
  readonly files: readonly [ClaimRequest, ...ClaimRequest[]];
  readonly input?: Json;
  readonly type: "start";
}

export type SignRequest =
  | {
      readonly grant: string;
      readonly operation: "putObject";
      readonly type: "sign";
    }
  | {
      readonly grant: string;
      readonly operation: "uploadPart";
      readonly partNumber: number;
      readonly type: "sign";
      readonly uploadId: string;
    }
  | {
      readonly grant: string;
      readonly operation: "completeMultipartUpload" | "abortMultipartUpload";
      readonly type: "sign";
      readonly uploadId: string;
    };

export interface OpenRequest {
  readonly grant: string;
  readonly type: "open";
}

export interface CompleteRequest {
  readonly grant: string;
  readonly type: "complete";
}

export type EndpointRequest =
  | StartRequest
  | OpenRequest
  | SignRequest
  | CompleteRequest;

export type RefusalCode =
  | "bad_input"
  | "forbidden"
  | "invalid_type"
  | "not_stored"
  | "too_large";

export interface RefusalIssue {
  readonly file: string | null;
  readonly message: string;
  readonly path: readonly (string | number)[];
}

export interface RefusalBody {
  readonly code: RefusalCode;
  readonly detail: string;
  readonly issues?: readonly RefusalIssue[];
  readonly message: string;
}
