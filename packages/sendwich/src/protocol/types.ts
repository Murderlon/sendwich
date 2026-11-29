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
