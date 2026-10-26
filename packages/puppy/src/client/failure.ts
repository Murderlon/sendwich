import * as Data from "effect/Data";

import type { Json } from "#protocol";

import type { UploadError } from "./types.js";

export class UploadFailure extends Data.TaggedError("UploadFailure")<{
  readonly error: UploadError<Json>;
}> {}

export const networkFailure = new UploadFailure({
  error: {
    code: "network",
    message:
      "The upload endpoint could not be reached. Check the connection and try again.",
    retryable: true,
  },
});

export const serverFailure = (message: string) =>
  new UploadFailure({ error: { code: "server", message, retryable: false } });
