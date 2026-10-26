import { describe, expect, it } from "@effect/vitest";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AlreadyExists } from "puppy/server";
import type { PutOptions, Storage } from "puppy/server";

class StorageRejected extends Data.TaggedError("StorageRejected")<{
  readonly cause: unknown;
}> {}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const bodyOf = (...chunks: readonly Uint8Array[]) =>
  Stream.toReadableStream(Stream.fromIterable(chunks));

const options = (
  overrides: Partial<PutOptions> & Pick<PutOptions, "uploadId">
): PutOptions => ({
  ifAbsent: true,
  signal: new AbortController().signal,
  size: png.byteLength,
  type: "image/png",
  ...overrides,
});

const lift =
  <Args extends readonly unknown[], A>(method: (...args: Args) => Promise<A>) =>
  (...args: Args): Effect.Effect<A, StorageRejected> =>
    Effect.tryPromise({
      catch: (cause) => new StorageRejected({ cause }),
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's own Promise to tryPromise
      try: () => method(...args),
    });

const effects = (storage: Storage) => ({
  get: lift(storage.get),
  head: lift(storage.head),
  put: lift(storage.put),
});

const outcome = (put: Effect.Effect<void, StorageRejected>) =>
  put.pipe(
    Effect.as("stored"),
    Effect.catchTag("StorageRejected", ({ cause }) =>
      Effect.succeed(
        cause instanceof AlreadyExists ? "already exists" : "failed"
      )
    )
  );

const readAll = (storage: ReturnType<typeof effects>, key: string) =>
  Effect.gen(function* readObject() {
    const object = yield* storage.get(key);

    if (object === null) {
      return null;
    }

    const chunks = yield* Stream.fromReadableStream({
      evaluate: () => object.body,
      onError: (cause) => new StorageRejected({ cause }),
    }).pipe(Stream.runCollect);

    return {
      bytes: chunks.flatMap((chunk) => [...chunk]),
      size: object.size,
      type: object.type,
      uploadId: object.uploadId,
    };
  });

const failsAfterFirstChunk = () => {
  let pulls = 0;

  return new ReadableStream<Uint8Array>({
    pull: (controller) => {
      pulls += 1;

      if (pulls === 1) {
        controller.enqueue(png.subarray(0, 4));

        return;
      }

      controller.error(new Error("the disk went away"));
    },
  });
};

const abortsAfterFirstChunk = () => {
  const controller = new AbortController();
  let pulls = 0;

  const body = new ReadableStream<Uint8Array>({
    pull: (stream) => {
      pulls += 1;

      if (pulls === 1) {
        stream.enqueue(png.subarray(0, 4));

        return;
      }

      controller.abort(new Error("the client went away"));
    },
  });

  return { body, signal: controller.signal };
};

export const storageConformance = (
  name: string,
  makeStorage: () => Storage
) => {
  describe(`${name} meets the storage contract`, () => {
    it.effect("makes a create visible to the next head and get", () =>
      Effect.gen(function* readAfterWrite() {
        const storage = effects(makeStorage());

        yield* storage.put(
          "avatars/u1.png",
          bodyOf(png.subarray(0, 3), png.subarray(3)),
          options({ uploadId: "upl_1" })
        );

        expect(yield* storage.head("avatars/u1.png")).toEqual({
          size: 8,
          type: "image/png",
          uploadId: "upl_1",
        });
        expect(yield* readAll(storage, "avatars/u1.png")).toEqual({
          bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
          size: 8,
          type: "image/png",
          uploadId: "upl_1",
        });
      })
    );

    it.effect("leaves nothing when the body errors after one chunk", () =>
      Effect.gen(function* erroringBody() {
        const storage = effects(makeStorage());

        expect(
          yield* outcome(
            storage.put(
              "avatars/u1.png",
              failsAfterFirstChunk(),
              options({ uploadId: "upl_1" })
            )
          )
        ).toBe("failed");
        expect(yield* storage.head("avatars/u1.png")).toBeNull();
        expect(yield* readAll(storage, "avatars/u1.png")).toBeNull();
      })
    );

    it.effect("leaves nothing when the signal aborts mid-stream", () =>
      Effect.gen(function* abortedBody() {
        const storage = effects(makeStorage());
        const { body, signal } = abortsAfterFirstChunk();

        expect(
          yield* outcome(
            storage.put(
              "avatars/u1.png",
              body,
              options({ signal, uploadId: "upl_1" })
            )
          )
        ).toBe("failed");
        expect(yield* storage.head("avatars/u1.png")).toBeNull();
        expect(yield* readAll(storage, "avatars/u1.png")).toBeNull();
      })
    );

    it.effect(
      "keeps exactly one of two racing creates, with its own uploadId",
      () =>
        Effect.gen(function* racingCreates() {
          const storage = effects(makeStorage());

          const racer = (uploadId: string, byte: number) =>
            outcome(
              storage.put(
                "avatars/u1.png",
                bodyOf(new Uint8Array([byte]), new Uint8Array([byte])),
                options({ size: 2, uploadId })
              )
            );

          const results = yield* Effect.all(
            [racer("upl_a", 1), racer("upl_b", 2)],
            { concurrency: "unbounded" }
          );

          const head = yield* storage.head("avatars/u1.png");
          const winner = results[0] === "stored" ? "upl_a" : "upl_b";

          expect(results.toSorted()).toEqual(["already exists", "stored"]);
          expect(head).toEqual({
            size: 2,
            type: "image/png",
            uploadId: winner,
          });
          expect((yield* readAll(storage, "avatars/u1.png"))?.bytes).toEqual(
            winner === "upl_a" ? [1, 1] : [2, 2]
          );
        })
    );

    it.effect("keeps the first object when a later create finds it", () =>
      Effect.gen(function* createOnly() {
        const storage = effects(makeStorage());

        const put = (uploadId: string, byte: number) =>
          outcome(
            storage.put(
              "avatars/u1.png",
              bodyOf(new Uint8Array([byte])),
              options({ size: 1, uploadId })
            )
          );

        expect(yield* put("upl_a", 1)).toBe("stored");
        expect(yield* put("upl_b", 2)).toBe("already exists");
        expect(yield* storage.head("avatars/u1.png")).toEqual({
          size: 1,
          type: "image/png",
          uploadId: "upl_a",
        });
      })
    );
  });
};
