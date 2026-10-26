// @effect-diagnostics-next-line nodeBuiltinImport:off -- filesystem storage is a Node-specific server boundary
import { constants } from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- filesystem storage is a Node-specific server boundary
import * as fs from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- filesystem storage is a Node-specific server boundary
import type { FileHandle } from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- filesystem storage resolves paths at its Node boundary
import path from "node:path";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- filesystem storage bridges Node file streams to the public web stream contract
import { Readable } from "node:stream";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AlreadyExists, defineStorage, PuppyError } from "puppy/server";
import type { PutOptions, Storage } from "puppy/server";

class DiskFailure extends Data.TaggedError("DiskFailure")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

const metadata = Schema.Struct({
  type: Schema.String,
  uploadId: Schema.String,
});

const decodeMetadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(metadata)
);

const magic = Buffer.from("PUPPYFS1");

const prefixSize = 12;

const maxMetadata = 65_536;

const safeKey = Schema.String.check(
  Schema.makeFilter(
    (key) =>
      key.length > 0 &&
      !/[\\\p{Cc}]/u.test(key) &&
      key
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== "..")
  )
);

const decodeKey = Schema.decodeUnknownEffect(safeKey);

const codeIs = (cause: unknown, code: string) =>
  Predicate.hasProperty(cause, "code") && cause.code === code;

const pathMessage =
  "Cannot use puppy storage path. Use ordinary directories and files without symlinks, and shorten long path segments.";

const keyMessage =
  "Invalid puppy storage key. Use a relative path with non-empty segments and no dot segments, backslashes or control characters.";

const metadataMessage =
  "Invalid puppy file metadata. Restore or delete the damaged object.";

const abortMessage = "The upload was aborted. Start the upload again.";

const readMisses = ["ENOENT", "ENOTDIR", "EISDIR"];

const absent = <A>(
  effect: Effect.Effect<A, DiskFailure>,
  codes: readonly string[] = ["ENOENT"]
) =>
  effect.pipe(
    Effect.catchIf(
      (error) => codes.some((code) => codeIs(error.cause, code)),
      () => Effect.succeed(null)
    )
  );

// oxlint-disable-next-line typescript/promise-function-async -- this is the public Promise boundary over Effect internals
const publicResult = <A, E>(effect: Effect.Effect<A, E | DiskFailure>) =>
  effect.pipe(
    Effect.mapError((fault) =>
      fault instanceof DiskFailure
        ? new PuppyError("server", fault.message, { cause: fault })
        : fault
    ),
    Effect.runPromise
  );

const whenAborted = (signal: AbortSignal): Effect.Effect<never, DiskFailure> =>
  Effect.callback((resume) => {
    const abort = () => {
      resume(
        Effect.fail(
          new DiskFailure({ cause: signal.reason, message: abortMessage })
        )
      );
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

export const fsStorage = ({
  directory,
  id,
  publicUrl,
}: {
  readonly directory: string;
  readonly id?: string;
  readonly publicUrl?: string;
}): Storage => {
  const root = path.resolve(directory);
  const baseUrl = publicUrl?.replace(/\/+$/u, "");

  const mount =
    baseUrl !== undefined && baseUrl.startsWith("/") ? baseUrl : undefined;

  const failure = (
    cause: unknown,
    message = `Cannot access puppy storage directory "${root}". Check that it exists and is writable by the server.`
  ) =>
    new DiskFailure({
      cause,
      message,
    });

  const io = <Args extends readonly unknown[], A>(
    run: (...args: Args) => Promise<A>,
    ...args: Args
  ) =>
    Effect.tryPromise({
      catch: (cause) =>
        failure(
          cause,
          ["ELOOP", "EISDIR", "ENOTDIR", "ENAMETOOLONG"].some((code) =>
            codeIs(cause, code)
          )
            ? pathMessage
            : undefined
        ),
      // oxlint-disable-next-line typescript/promise-function-async -- this thunk hands the Node filesystem Promise to Effect
      try: () => run(...args),
    }).pipe(Effect.uninterruptible);

  const close = (file: FileHandle) =>
    io(file.close.bind(file)).pipe(Effect.orDie);

  const location = Effect.fnUntraced(function* locate(
    key: string,
    create: boolean
  ) {
    yield* decodeKey(key).pipe(
      Effect.mapError((cause) => failure(cause, keyMessage))
    );

    if (create) {
      yield* io(fs.mkdir, root, { recursive: true });
    }

    const segments = key.split("/");
    let parent = root;

    for (const segment of segments.slice(0, -1)) {
      parent = path.join(parent, segment);
      const current = parent;

      if (create) {
        yield* io(fs.mkdir, current).pipe(
          Effect.catchIf(
            (error) => codeIs(error.cause, "EEXIST"),
            () => Effect.void
          )
        );
      }

      const stat = yield* io(fs.lstat, current);

      if (stat.isSymbolicLink() || (create && !stat.isDirectory())) {
        return yield* Effect.fail(
          failure(`Unsafe storage parent "${current}"`, pathMessage)
        );
      }
    }

    return path.join(root, key);
  });

  const readPrefix = Effect.fnUntraced(function* readBytes(
    file: FileHandle,
    length: number,
    start: number
  ) {
    const bytes = Buffer.alloc(length);
    let offset = 0;

    while (offset < length) {
      const position = offset;

      const { bytesRead } = yield* io(file.read.bind(file), {
        buffer: bytes,
        length: length - position,
        offset: position,
        position: start + position,
      });

      if (bytesRead === 0) {
        break;
      }

      offset += bytesRead;
    }

    return bytes.subarray(0, offset);
  });

  const inspect = Effect.fnUntraced(function* inspectFile(file: FileHandle) {
    // oxlint-disable-next-line typescript/promise-function-async -- this thunk preserves the zero-argument Node stat overload at the Effect boundary
    const stat = yield* io(() => file.stat());
    const prefix = yield* readPrefix(file, prefixSize, 0);

    if (!prefix.subarray(0, magic.length).equals(magic)) {
      return {
        offset: 0,
        size: stat.size,
        type: "application/octet-stream",
        uploadId: null,
      };
    }

    const length = prefix.length === prefixSize ? prefix.readUInt32BE(8) : 0;

    if (
      length === 0 ||
      length > maxMetadata ||
      prefixSize + length > stat.size
    ) {
      return yield* Effect.fail(
        failure("Invalid puppy file header", metadataMessage)
      );
    }

    const header = yield* readPrefix(file, length, prefixSize);

    const meta = yield* decodeMetadata(header.toString("utf-8")).pipe(
      Effect.mapError((cause) => failure(cause, metadataMessage))
    );

    const offset = prefixSize + length;

    return { ...meta, offset, size: stat.size - offset };
  });

  const open = Effect.fnUntraced(function* openFile(key: string) {
    const target = yield* location(key, false);

    return yield* io(
      fs.open,
      target,
      constants.O_RDONLY + constants.O_NOFOLLOW
    );
  });

  const head = (key: string) =>
    absent(
      Effect.scoped(
        Effect.gen(function* readHead() {
          const file = yield* Effect.acquireRelease(open(key), close);
          const { size, type, uploadId } = yield* inspect(file);

          return { size, type, uploadId };
        })
      ),
      readMisses
    );

  const get = (key: string) =>
    absent(
      Effect.gen(function* readBody() {
        const file = yield* open(key);

        const { offset, size, type, uploadId } = yield* inspect(file).pipe(
          Effect.onError(() => close(file))
        );

        const body = Readable.toWeb(file.createReadStream({ start: offset }), {
          strategy: { highWaterMark: 1 },
        });

        return { body, size, type, uploadId };
      }),
      readMisses
    );

  const put = Effect.fnUntraced(function* putObject(
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ) {
    const target = yield* location(key, true);

    const temporary = path.join(
      path.dirname(target),
      `.puppy-tmp-${Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(16))).toString("hex")}`
    );

    const header = Buffer.from(
      JSON.stringify({ type: options.type, uploadId: options.uploadId })
    );

    if (header.length > maxMetadata) {
      return yield* Effect.fail(
        failure(
          "Puppy object metadata exceeds 64 KiB",
          "Puppy object metadata exceeds 64 KiB. Shorten the type or uploadId."
        )
      );
    }

    const prefix = Buffer.alloc(prefixSize);
    magic.copy(prefix);
    prefix.writeUInt32BE(header.length, 8);

    return yield* Effect.scoped(
      Effect.gen(function* writeObject() {
        const file = yield* Effect.acquireRelease(
          io(fs.open, temporary, "wx", 0o600),
          (handle) =>
            close(handle).pipe(
              Effect.ensuring(
                io(fs.rm, temporary, { force: true }).pipe(Effect.orDie)
              )
            )
        );

        yield* io(file.writeFile.bind(file), Buffer.concat([prefix, header]));
        yield* Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) =>
            failure(
              cause,
              "Cannot read the upload body. Send the complete file again."
            ),
        }).pipe(
          Stream.runForEach((chunk) => io(file.writeFile.bind(file), chunk)),
          Effect.raceFirst(whenAborted(options.signal))
        );
        yield* io(file.sync.bind(file));

        if (options.signal.aborted) {
          return yield* Effect.fail(
            failure(options.signal.reason, abortMessage)
          );
        }

        yield* io(
          options.ifAbsent ? fs.link : fs.rename,
          temporary,
          target
        ).pipe(
          Effect.catchIf(
            (error) => codeIs(error.cause, "EEXIST"),
            () => Effect.fail(new AlreadyExists(key))
          )
        );

        const parent = yield* Effect.acquireRelease(
          io(fs.open, path.dirname(target), "r"),
          close
        );

        return yield* io(parent.sync.bind(parent));
      })
    );
  });

  const remove = (key: string) =>
    absent(
      location(key, false).pipe(
        Effect.flatMap((target) => io(fs.unlink, target))
      )
    );

  const url = (key: string) =>
    decodeKey(key).pipe(
      Effect.mapError((cause) => failure(cause, keyMessage)),
      Effect.as(
        baseUrl === undefined
          ? null
          : `${baseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`
      )
    );

  return defineStorage({
    delete: flow(remove, Effect.asVoid, publicResult),
    get: flow(get, publicResult),
    head: flow(head, publicResult),
    id: id ?? `fs:${root}`,
    mount,
    put: flow(put, publicResult),
    url: flow(url, publicResult),
  });
};
