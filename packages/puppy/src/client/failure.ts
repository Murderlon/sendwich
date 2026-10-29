import * as Data from "effect/Data";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

import type { UploadError } from "./types.js";

export class UploadFailure extends Data.TaggedError("UploadFailure")<{
  readonly error: UploadError;
}> {}

export const networkFailure = new UploadFailure({
  error: {
    code: "network",
    message:
      "The upload endpoint could not be reached. Check the connection and try again.",
    retryable: true,
  },
});

export const messageOf = (cause: unknown) =>
  Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
    ? cause.message
    : String(cause);

export const failure = (error: UploadError): UploadFailure =>
  new UploadFailure({ error });

export const serverFailure = (message: string) =>
  new UploadFailure({
    error: { code: "server", message, retryable: false },
  });

export const retrying = (attempts: number) => ({
  schedule: Schedule.exponential("1 second"),
  times: attempts - 1,
  while: ({ error }: UploadFailure) => error.retryable,
});
