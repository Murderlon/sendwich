import * as Data from "effect/Data";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";

import type { UploadError } from "./types.js";

export class UploadFailure extends Data.TaggedError("UploadFailure")<{
  readonly error: UploadError;
}> {}

type Unworded<Error> = Error extends unknown ? Omit<Error, "message"> : never;

export type ErrorFacts = Unworded<UploadError>;

export const userMessages: Readonly<Record<UploadError["code"], string>> = {
  bad_input: "The upload was refused. Check the file and try again.",
  forbidden: "You are not allowed to upload this file.",
  invalid_type: "This type of file is not accepted.",
  network: "The upload could not connect. Check your connection and try again.",
  server: "The upload did not go through. Try again later.",
  timeout: "The upload took too long. Try again.",
  too_large: "This file is too large to upload.",
  transform: "This file could not be prepared for upload.",
};

const unretriedServer = "This file could not be uploaded.";

const wordingOf = (facts: ErrorFacts) =>
  facts.code === "server" && !facts.retryable
    ? unretriedServer
    : userMessages[facts.code];

export const worded = (
  facts: ErrorFacts,
  message: string = wordingOf(facts)
): UploadError => ({ ...facts, message });

export const failure = (facts: ErrorFacts, message?: string): UploadFailure =>
  new UploadFailure({ error: worded(facts, message) });

export const networkFailure = failure({
  code: "network",
  detail:
    "The upload endpoint could not be reached. Check the connection and try again.",
  retryable: true,
});

export const messageOf = (cause: unknown) =>
  Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
    ? cause.message
    : String(cause);

export const serverFailure = (detail: string) =>
  failure({ code: "server", detail, retryable: false });

const firstBackoff = 1000;

export const backoffMillis = (attempt: number) =>
  firstBackoff * 2 ** (attempt - 1);

export const retrying = (attempts: number) => ({
  schedule: Schedule.exponential(firstBackoff),
  times: attempts - 1,
  while: ({ error }: UploadFailure) => error.retryable,
});
