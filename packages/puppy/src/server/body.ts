import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { RefusalBody } from "#protocol";

import { refusalMessages } from "./refusal-messages.js";

const maxBodyBytes = 16 * 1024 ** 2;

export class BodyRefused extends Data.TaggedError("BodyRefused")<{
  readonly reason: "unreadable" | "too_large";
  readonly cause?: unknown;
}> {}

export const tooLarge = {
  body: {
    code: "bad_input",
    detail: `puppy/server stopped reading the request body past ${maxBodyBytes} bytes (16 MiB). s3Upload sends every file of a batch in one request, so only a batch of tens of thousands of files, or thousands with large meta, reaches this. Upload fewer files at once, or keep meta small.`,
    message: refusalMessages.bad_input,
  } satisfies RefusalBody,
  status: 413,
} as const;

const joined = (chunks: Iterable<Uint8Array>, bytes: number) => {
  const body = new Uint8Array(bytes);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
};

export const cappedBody = (
  chunks: Stream.Stream<Uint8Array, BodyRefused>
): Effect.Effect<Uint8Array<ArrayBuffer>, BodyRefused> =>
  chunks.pipe(
    Stream.mapAccumEffect(
      () => 0,
      (bytes, chunk) =>
        bytes + chunk.byteLength > maxBodyBytes
          ? Effect.fail(new BodyRefused({ reason: "too_large" }))
          : Effect.succeed([bytes + chunk.byteLength, [chunk]] as const)
    ),
    Stream.runCollect,
    Effect.map((collected) =>
      joined(
        collected,
        collected.reduce((bytes, chunk) => bytes + chunk.byteLength, 0)
      )
    )
  );
