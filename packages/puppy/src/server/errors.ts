// oxlint-disable max-classes-per-file -- the three public error classes share one plain module so the puppy/server declarations never import Effect
import type { ServerErrorCode } from "#protocol";

const defaultMessages: Readonly<Record<ServerErrorCode, string>> = {
  bad_input:
    "The upload request is not valid. Check the files and input you sent.",
  expired: "The upload token expired. Start the upload again.",
  forbidden: "You are not allowed to upload here.",
  invalid_type:
    "The file content does not match its type. Upload a file of an accepted type.",
  server: "The upload failed on the server. Try again.",
  timeout: "The upload took too long. Try again.",
  too_large: "The file is too large. Upload a smaller file.",
};

export class PuppyError extends Error {
  readonly code: ServerErrorCode;
  readonly field: string | undefined;

  constructor(
    code: ServerErrorCode,
    message?: string,
    options?: { readonly field?: string | undefined; readonly cause?: unknown }
  ) {
    super(message ?? defaultMessages[code], options);
    this.name = "PuppyError";
    this.code = code;
    this.field = options?.field;
  }
}

// oxlint-disable-next-line unicorn/custom-error-definition -- research/03-api/03-storage-and-files.md names this public class AlreadyExists
export class AlreadyExists extends Error {
  readonly key: string;

  constructor(key: string, options?: ErrorOptions) {
    super(`An object already exists at "${key}". Choose another key.`, options);
    this.name = "AlreadyExists";
    this.key = key;
  }
}

export type RefErrorCode =
  | "missing"
  | "invalid"
  | "expired"
  | "wrong_route"
  | "count";

export class RefError extends Error {
  readonly code: RefErrorCode;

  constructor(code: RefErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RefError";
    this.code = code;
  }
}
