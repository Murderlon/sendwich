import * as Option from "effect/Option";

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

export interface RequestLine {
  readonly method: "DELETE" | "POST" | "PUT";
  readonly query: Readonly<Record<string, string>>;
}

const methods = {
  abortMultipartUpload: "DELETE",
  completeMultipartUpload: "POST",
  createMultipartUpload: "POST",
  putObject: "PUT",
  uploadPart: "PUT",
} satisfies Record<S3Request["operation"], RequestLine["method"]>;

export interface S3Operation {
  readonly operation: S3Request["operation"];
  readonly uploadId?: string;
  readonly partNumber?: number;
}

export const requestOf = (request: S3Operation): RequestLine => ({
  method: methods[request.operation],
  query: {
    ...(request.operation === "createMultipartUpload" && { uploads: "" }),
    ...(request.partNumber !== undefined && {
      partNumber: String(request.partNumber),
    }),
    ...(request.uploadId !== undefined && { uploadId: request.uploadId }),
  },
});

export const contentTypeOf = (type: string) =>
  type === "" ? "application/octet-stream" : type;

const MiB = 1024 * 1024;

const GiB = 1024 * MiB;

export const partSizeOf = (size: number) =>
  Math.min(5 * GiB, Math.max(5 * MiB, Math.ceil(size / 200)));

export interface Part {
  readonly start: number;
  readonly end: number;
}

export const partsOf = (size: number, partSize: number): readonly Part[] =>
  Array.from({ length: Math.ceil(size / partSize) }, (_, index) => ({
    end: Math.min(size, (index + 1) * partSize),
    start: index * partSize,
  }));

const xmlEntities = new Map([
  ["&amp;", "&"],
  ["&apos;", "'"],
  ["&gt;", ">"],
  ["&lt;", "<"],
  ["&quot;", '"'],
]);

const unescapeXml = (entity: string) => {
  const code = Number(`0${entity.slice(2, -1)}`);

  return entity[1] === "#" && code <= 0x10_ff_ff
    ? String.fromCodePoint(code)
    : (xmlEntities.get(entity) ?? entity);
};

export const tagOf = (name: string, xml: string) =>
  Option.fromNullishOr(
    new RegExp(`<${name}>(?<text>[^<]+)</${name}>`, "u").exec(xml)?.groups?.text
  ).pipe(
    Option.map((text) =>
      text.replaceAll(
        /&(?:amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/giu,
        unescapeXml
      )
    )
  );
