import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Stream from "effect/Stream";
import { AlreadyExists, defineStorage } from "puppy/server";
import type { ObjectBody, ObjectHead, PutOptions, Storage } from "puppy/server";

interface StoredObject {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly uploadId: string;
}

class PutFailed extends Data.TaggedError("PutFailed")<{
  readonly key: string;
  readonly cause: unknown;
}> {}

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  let length = 0;

  for (const chunk of chunks) {
    length += chunk.byteLength;
  }

  const bytes = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
};

const whenAborted = (
  key: string,
  signal: AbortSignal
): Effect.Effect<never, PutFailed> =>
  Effect.callback((resume) => {
    const abort = () => {
      resume(Effect.fail(new PutFailed({ cause: signal.reason, key })));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

export const memoryStorage = (options?: {
  readonly id?: string;
  readonly mount?: string;
}): Storage => {
  const objects = new Map<string, StoredObject>();
  const mount = options?.mount;

  const put = (
    key: string,
    body: ReadableStream<Uint8Array>,
    { ifAbsent, signal, type, uploadId }: PutOptions
  ): Effect.Effect<void, PutFailed | AlreadyExists> =>
    Stream.fromReadableStream({
      evaluate: () => body,
      onError: (cause) => new PutFailed({ cause, key }),
    }).pipe(
      Stream.runCollect,
      Effect.raceFirst(whenAborted(key, signal)),
      Effect.flatMap((chunks) =>
        Effect.suspend(() => {
          if (ifAbsent && objects.has(key)) {
            return Effect.fail(new AlreadyExists(key));
          }

          objects.set(key, { bytes: concat(chunks), type, uploadId });

          return Effect.void;
        })
      )
    );

  const head = (key: string): Effect.Effect<ObjectHead | null> =>
    Effect.sync(() => {
      const object = objects.get(key);

      return object === undefined
        ? null
        : {
            size: object.bytes.byteLength,
            type: object.type,
            uploadId: object.uploadId,
          };
    });

  const get = (key: string): Effect.Effect<ObjectBody | null> =>
    Effect.sync(() => {
      const object = objects.get(key);

      return object === undefined
        ? null
        : {
            body: Stream.toReadableStream(
              Stream.make(new Uint8Array(object.bytes))
            ),
            size: object.bytes.byteLength,
            type: object.type,
            uploadId: object.uploadId,
          };
    });

  const remove = (key: string): Effect.Effect<void> =>
    Effect.sync(() => {
      objects.delete(key);
    });

  const url = (key: string): Effect.Effect<string | null> =>
    Effect.succeed(
      mount === undefined
        ? null
        : `${mount}/${key.split("/").map(encodeURIComponent).join("/")}`
    );

  return defineStorage({
    delete: flow(remove, Effect.runPromise),
    get: flow(get, Effect.runPromise),
    head: flow(head, Effect.runPromise),
    id: options?.id ?? "memory",
    mount,
    put: flow(put, Effect.runPromise),
    url: flow(url, Effect.runPromise),
  });
};
