import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Latch from "effect/Latch";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { PutOptions, PutOutcome, Storage } from "puppy/server";

export const secret = "a-test-secret-of-at-least-32-bytes";

export const origin = "http://localhost";

export const endpoint = `${origin}/api/upload`;

export const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

export const jpeg = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

export const granted = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        id: Schema.String,
        target: Schema.Struct({ url: Schema.String }),
        token: Schema.String,
      }),
    ]),
  })
);

export const declared = (size = png.byteLength, type = "image/png") => ({
  meta: {},
  name: "me.png",
  relativePath: null,
  size,
  type,
});

export const authorizeRequest = (
  route: string,
  body: string,
  headers: Readonly<Record<string, string>> | null = null
) =>
  new Request(`${endpoint}?route=${route}`, {
    body,
    headers: { "content-type": "application/json", ...(headers ?? { origin }) },
    method: "POST",
  });

export const putRequest = (
  url: string,
  token: string,
  ...chunks: readonly Uint8Array[]
) =>
  new Request(new URL(url, origin), {
    body: Stream.toReadableStream(Stream.fromIterable(chunks)),
    duplex: "half",
    headers: { origin, "x-puppy-token": token },
    method: "PUT",
  });

export const objectKey = (key: string) => !key.startsWith(".puppy/");

export interface Hold {
  readonly arrived: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
  readonly written: Effect.Effect<void>;
}

export interface Probe {
  readonly storage: Storage;
  readonly puts: readonly string[];
  readonly calls: readonly string[];
  readonly wrapErrors: () => void;
  readonly crashAfter: (match: (key: string) => boolean) => void;
  readonly crashBefore: (match: (key: string) => boolean) => void;
  readonly hold: (match: (key: string) => boolean) => Hold;
  readonly clearFaults: () => void;
}

type Fault =
  | {
      readonly kind: "after" | "before";
      readonly match: (key: string) => boolean;
    }
  | {
      readonly kind: "hold";
      readonly match: (key: string) => boolean;
      readonly arrived: Latch.Latch;
      readonly release: Latch.Latch;
      readonly written: Latch.Latch;
    };

export const probeStorage = (inner: Storage): Probe => {
  const puts: string[] = [];
  const calls: string[] = [];
  const faults: Fault[] = [];
  let wrapping = false;

  const counted =
    <Args extends readonly unknown[], A>(
      operation: string,
      run: (key: string, ...rest: Args) => Promise<A>
    ) =>
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the counted method only hands the inner storage's Promise on
    (key: string, ...rest: Args) => {
      calls.push(`${operation} ${key}`);

      return run(key, ...rest);
    };

  const write = (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ) =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the inner storage's Promise to Effect
      () => inner.put(key, body, options)
    );

  const put = (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ): Effect.Effect<PutOutcome> =>
    Effect.gen(function* faultyPut() {
      puts.push(key);
      calls.push(`put ${key}`);

      const index = faults.findIndex((fault) => fault.match(key));
      const [fault] = index === -1 ? [] : faults.splice(index, 1);

      if (wrapping) {
        return yield* write(key, body, options).pipe(
          Effect.catchDefect(() =>
            Effect.die(new Error("the probe storage replaced the stream error"))
          )
        );
      }

      if (fault === undefined) {
        return yield* write(key, body, options);
      }

      if (fault.kind === "before") {
        return yield* Effect.die(new Error(`crash before ${key}`));
      }

      if (fault.kind === "hold") {
        yield* fault.arrived.open;
        yield* fault.release.await;

        return yield* write(key, body, options).pipe(
          Effect.ensuring(fault.written.open)
        );
      }

      yield* write(key, body, options);

      return yield* Effect.die(new Error(`crash after ${key}`));
    });

  return {
    calls,
    clearFaults: () => {
      faults.length = 0;
    },
    crashAfter: (match) => {
      faults.push({ kind: "after", match });
    },
    crashBefore: (match) => {
      faults.push({ kind: "before", match });
    },
    hold: (match) => {
      const arrived = Latch.makeUnsafe();
      const release = Latch.makeUnsafe();
      const written = Latch.makeUnsafe();

      faults.push({ arrived, kind: "hold", match, release, written });

      return {
        arrived: arrived.await,
        release: Effect.asVoid(release.open),
        written: written.await,
      };
    },
    puts,
    storage: {
      ...inner,
      delete: counted("delete", inner.delete),
      get: counted("get", inner.get),
      head: counted("head", inner.head),
      presign:
        inner.presign === undefined
          ? undefined
          : counted("presign", inner.presign),
      put: flow(put, Effect.runPromise),
      url: counted("url", inner.url),
    } satisfies Storage,
    wrapErrors: () => {
      wrapping = true;
    },
  };
};

export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly body: unknown;
}

export const readResponse = (response: Response): Effect.Effect<Exchange> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
    () => response.text()
  ).pipe(
    Effect.map((text) => {
      const body: unknown = text === "" ? null : JSON.parse(text);

      return { body, headers: response.headers, status: response.status };
    })
  );

export const send = <Ctx>(
  router: {
    readonly fetch: (
      request: Request,
      options: { readonly context: () => Ctx }
    ) => Promise<Response>;
  },
  request: Request,
  context: () => Ctx
): Effect.Effect<Exchange> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the router's Promise to Effect
    () => router.fetch(request, { context })
  ).pipe(Effect.flatMap(readResponse));

export const storeObject = (
  storage: Storage,
  key: string,
  uploadId: string,
  bytes: Uint8Array = png,
  type = "image/png",
  ifAbsent = true
): Effect.Effect<void> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
    () =>
      storage.put(key, Stream.toReadableStream(Stream.make(bytes)), {
        ifAbsent,
        signal: new AbortController().signal,
        size: bytes.byteLength,
        type,
        uploadId,
      })
  );

export const headOf = (storage: Storage, key: string) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
    () => storage.head(key)
  );

export const removeObject = (storage: Storage, key: string) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
    () => storage.delete(key)
  );

export const objectBytes = (
  storage: Storage,
  key: string
): Effect.Effect<Uint8Array | null> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
    () => storage.get(key)
  ).pipe(
    Effect.flatMap((object) =>
      object === null
        ? Effect.succeed(null)
        : Stream.fromReadableStream({
            evaluate: () => object.body,
            onError: (cause) =>
              new Error("the object could not be read", { cause }),
          }).pipe(Stream.mkUint8Array, Effect.orDie)
    )
  );

export const readJson = <A>(
  storage: Storage,
  key: string,
  schema: Schema.Codec<A, unknown>
): Effect.Effect<A | null> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to Effect
    () => storage.get(key)
  ).pipe(
    Effect.flatMap((object) =>
      object === null
        ? Effect.succeed(null)
        : Stream.fromReadableStream({
            evaluate: () => object.body,
            onError: (cause) =>
              new Error("the object could not be read", { cause }),
          }).pipe(
            Stream.mkUint8Array,
            Effect.map((bytes) => new TextDecoder().decode(bytes)),
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.fromJsonString(schema))
            ),
            Effect.orDie
          )
    )
  );
