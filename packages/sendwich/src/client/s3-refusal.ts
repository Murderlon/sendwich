import * as Option from "effect/Option";

import { tagOf } from "#protocol";
import type { S3Request } from "#protocol/types";

import type { Reply } from "./transport.js";
import { placeOf } from "./transport.js";
import type { UploadError } from "./types.js";

const refusals = {
  busy: { code: "server", hint: () => "Try again later.", retryable: true },
  forbidden: {
    code: "forbidden",
    hint: (signs) =>
      `Check that ${signs} with the headers it returns, using current credentials that may write to the bucket.`,
    retryable: false,
  },
  gone: {
    code: "server",
    hint: () =>
      "The multipart upload is gone, so the next attempt starts it over.",
    retryable: true,
  },
  refused: {
    code: "server",
    hint: (signs) => `Check that ${signs} in an existing bucket.`,
    retryable: false,
  },
  timeout: { code: "timeout", hint: () => "Try again.", retryable: true },
  too_large: {
    code: "too_large",
    hint: () =>
      "Send a smaller file, or upload it in parts with the multipart option. One PUT to S3 takes at most 5 GB.",
    retryable: false,
  },
} as const satisfies Record<
  string,
  {
    readonly code: UploadError["code"];
    readonly hint: (signs: string) => string;
    readonly retryable: boolean;
  }
>;

const refusalBy = new Map<number | string, keyof typeof refusals>([
  ["AccessDenied", "forbidden"],
  ["EntityTooLarge", "too_large"],
  ["ExpiredToken", "forbidden"],
  ["InternalError", "busy"],
  ["InvalidAccessKeyId", "forbidden"],
  ["NoSuchUpload", "gone"],
  ["RequestTimeout", "timeout"],
  ["ServiceUnavailable", "busy"],
  ["SignatureDoesNotMatch", "forbidden"],
  ["SlowDown", "busy"],
  [401, "forbidden"],
  [403, "forbidden"],
  [408, "timeout"],
  [413, "too_large"],
  [429, "busy"],
]);

const errorDocument = /^\s*(?:<\?xml[^>]*\?>\s*)?<Error[\s>]/u;

const completeResult = /<CompleteMultipartUploadResult[\s>/]/u;

export const isRefused = (
  { status, text }: Reply,
  operation: S3Request["operation"]
) =>
  status < 200 ||
  status > 299 ||
  errorDocument.test(text) ||
  (operation === "completeMultipartUpload" && !completeResult.test(text));

export const s3RefusalOf = (
  { status, text }: Reply,
  url: URL,
  signs: string
) => {
  const code = tagOf("Code", text);

  const refusal = code.pipe(
    Option.flatMap((name) => Option.fromUndefinedOr(refusalBy.get(name))),
    Option.getOrElse(
      () => refusalBy.get(status) ?? (status >= 500 ? "busy" : "refused")
    )
  );

  const { hint, ...error } = refusals[refusal];

  const detail = [
    `S3 refused the upload to ${placeOf(url)} with ${[status, ...Option.toArray(code)].join(" ")}.`,
    ...Option.toArray(tagOf("Message", text)),
    hint(signs),
  ].join(" ");

  return {
    facts:
      error.code === "forbidden"
        ? { ...error, data: text, detail }
        : { ...error, detail },
    gone: refusal === "gone",
  };
};
