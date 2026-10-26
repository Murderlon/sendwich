// @effect-diagnostics-next-line nodeBuiltinImport:off -- storage tests use real Node processes and filesystem state
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- storage tests inspect real files and create synchronous conformance factories
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- storage tests build paths to real disk fixtures
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as fc from "fast-check";
import {
  AlreadyExists,
  createPuppy,
  publicAccess,
  PuppyError,
} from "puppy/server";
import type { Storage } from "puppy/server";
import { fsStorage } from "puppy/storage/fs";
import { afterEach } from "vitest";

import {
  authorizeRequest,
  declared,
  png,
  putRequest,
  send,
} from "../server/fixtures.js";
import { storageConformance } from "./conformance.js";

class TestFailure extends Data.TaggedError("TestFailure")<{
  readonly cause: unknown;
}> {}

const lift = <Args extends readonly unknown[], A>(
  method: (...args: Args) => Promise<A>,
  ...args: Args
) =>
  Effect.tryPromise({
    catch: (cause) => new TestFailure({ cause }),
    // oxlint-disable-next-line typescript/promise-function-async -- this thunk calls the public Promise boundary from an Effect test
    try: () => method(...args),
  });

const directories: string[] = [];

const temporaryDirectory = () => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), "puppy-fs-"));

  directories.push(directory);

  return directory;
};

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { force: true, recursive: true });
  }
});

const put = (
  storage: Storage,
  key: string,
  uploadId = "upload-1",
  bytes = png
) =>
  lift(storage.put, key, Stream.toReadableStream(Stream.make(bytes)), {
    ifAbsent: true,
    signal: new AbortController().signal,
    size: bytes.byteLength,
    type: "image/png",
    uploadId,
  });

storageConformance("fsStorage", () =>
  fsStorage({ directory: temporaryDirectory() })
);

describe("fsStorage disk behavior", () => {
  it.effect(
    "survives a process crash after the temp write and before the hard link",
    () =>
      Effect.gen(function* crashBeforePublish() {
        const directory = temporaryDirectory();

        const child = spawnSync(
          process.execPath,
          [
            "--conditions=@puppy/source",
            path.resolve("test/storage/fs-crash.ts"),
            directory,
          ],
          { encoding: "utf-8" }
        );

        expect(child.stderr).toBe("");
        expect(child.signal).toBe("SIGKILL");
        expect(fs.readdirSync(directory)).toEqual([
          expect.stringMatching(/^\.puppy-tmp-/u),
        ]);

        const storage = fsStorage({ directory });

        expect(yield* lift(storage.head, "file.png")).toBeNull();
        expect(yield* lift(storage.get, "file.png")).toBeNull();

        yield* put(storage, "file.png");

        expect(yield* lift(fsStorage({ directory }).head, "file.png")).toEqual({
          size: 12,
          type: "image/png",
          uploadId: "upload-1",
        });
      })
  );

  it.effect("does not adopt a foreign file at a pending upload key", () =>
    Effect.gen(function* foreignObject() {
      const directory = temporaryDirectory();
      const storage = fsStorage({ directory });
      let uploaded = 0;

      const p = createPuppy()({
        secret: "a-test-secret-of-at-least-32-bytes",
        storage,
      });

      const router = p.router({
        avatar: p
          .route({ accept: ["image/png"] })
          .authorize(publicAccess)
          .key(() => "foreign.png")
          .onUploaded(() => {
            uploaded += 1;

            return { saved: true };
          }),
      });

      const authorization = yield* send(
        router,
        authorizeRequest(
          "avatar",
          JSON.stringify({ files: [declared()], input: null })
        ),
        () => ({})
      );

      const decode = Schema.decodeUnknownEffect(
        Schema.Struct({
          files: Schema.Tuple([
            Schema.Struct({
              target: Schema.Struct({ url: Schema.String }),
              token: Schema.String,
            }),
          ]),
        })
      );

      const {
        files: [file],
      } = yield* decode(authorization.body);

      expect(
        fs.existsSync(path.join(directory, ".puppy/receipts/foreign.png.json"))
      ).toBe(true);
      fs.writeFileSync(path.join(directory, "foreign.png"), png);

      expect(yield* lift(storage.head, "foreign.png")).toEqual({
        size: 12,
        type: "application/octet-stream",
        uploadId: null,
      });

      const response = yield* send(
        router,
        putRequest(file.target.url, file.token, png),
        () => ({})
      );

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        code: "server",
        message: `The key "foreign.png" already belongs to another upload or object. Include file.id in the key that the route's key() returns, so every upload gets its own key.`,
        retryable: false,
      });

      const retry = yield* send(
        router,
        putRequest(file.target.url, file.token, png),
        () => ({})
      );

      expect(retry.status).toBe(500);
      expect(retry.body).toEqual(response.body);
      expect(uploaded).toBe(0);
      expect(fs.readFileSync(path.join(directory, "foreign.png"))).toEqual(
        Buffer.from(png)
      );
      expect(yield* lift(storage.head, "foreign.png")).toMatchObject({
        uploadId: null,
      });
    })
  );

  it.effect(
    "derives mount and encoded URLs from publicUrl, or stays private",
    () =>
      Effect.gen(function* publicUrls() {
        const directory = temporaryDirectory();
        const storage = fsStorage({ directory, publicUrl: "/files/" });

        const cdn = fsStorage({
          directory,
          publicUrl: "https://cdn.example.com/uploads/",
        });

        expect(storage.id).toBe(`fs:${directory}`);
        expect(storage.mount).toBe("/files");
        expect(yield* lift(storage.url, "a b/logo#.png")).toBe(
          "/files/a%20b/logo%23.png"
        );
        expect(cdn.mount).toBeUndefined();
        expect(yield* lift(cdn.url, "a b.png")).toBe(
          "https://cdn.example.com/uploads/a%20b.png"
        );
        expect(
          yield* lift(fsStorage({ directory }).url, "file.png")
        ).toBeNull();
      })
  );

  it.effect(
    "rejects traversal and symlink parents without writing outside the directory",
    () =>
      Effect.gen(function* safePaths() {
        const parent = temporaryDirectory();
        const directory = path.join(parent, "storage");
        const outside = path.join(parent, "outside");

        fs.mkdirSync(directory);
        fs.mkdirSync(outside);

        const storage = fsStorage({ directory });

        fs.symlinkSync(outside, path.join(directory, "linked"));

        for (const key of [
          "../outside/escape.png",
          `${outside}/escape.png`,
          "a/../../outside/escape.png",
          "linked/escape.png",
        ]) {
          const result = yield* put(storage, key).pipe(Effect.result);

          expect(result._tag).toBe("Failure");
        }

        expect(fs.readdirSync(outside)).toEqual([]);
        expect(fs.readdirSync(directory)).toEqual(["linked"]);
      })
  );

  it.effect("names a read-only directory in its server error", () =>
    Effect.gen(function* readOnlyDirectory() {
      const directory = temporaryDirectory();
      const storage = fsStorage({ directory });

      fs.chmodSync(directory, 0o500);

      const error = yield* put(storage, "file.png").pipe(Effect.flip);

      expect(error.cause).toBeInstanceOf(PuppyError);
      expect(error.cause).toMatchObject({
        code: "server",
        message: `Cannot access puppy storage directory "${directory}". Check that it exists and is writable by the server.`,
      });
      expect(fs.readdirSync(directory)).toEqual([]);

      fs.chmodSync(directory, 0o700);
    })
  );

  it.effect(
    "matches a create and delete model across generated command sequences and fresh instances",
    () =>
      Effect.gen(function* objectModel() {
        const sequences = fc.sample(
          fc.array(
            fc.record({
              action: fc.constantFrom("put", "delete", "head"),
              id: fc.string({ maxLength: 12, minLength: 1 }),
              key: fc.constantFrom("a.png", "nested/b.png"),
            }),
            { maxLength: 25, minLength: 1 }
          ),
          { numRuns: 25, seed: 808 }
        );

        for (const sequence of sequences) {
          const directory = temporaryDirectory();
          const model = new Map<string, string>();

          for (const command of sequence) {
            const storage = fsStorage({ directory });

            if (command.action === "put") {
              const result = yield* put(storage, command.key, command.id).pipe(
                Effect.result
              );

              if (model.has(command.key)) {
                expect(result._tag).toBe("Failure");

                if (Result.isFailure(result)) {
                  expect(result.failure.cause).toBeInstanceOf(AlreadyExists);
                }
              } else {
                expect(result._tag).toBe("Success");
                model.set(command.key, command.id);
              }
            } else if (command.action === "delete") {
              yield* lift(storage.delete, command.key);
              model.delete(command.key);
            }

            expect(yield* lift(storage.head, command.key)).toEqual(
              model.has(command.key)
                ? {
                    size: 12,
                    type: "image/png",
                    uploadId: model.get(command.key),
                  }
                : null
            );
          }

          expect(
            fs
              .readdirSync(directory, { recursive: true })
              .filter((entry) => entry.toString().includes(".puppy-tmp-"))
          ).toEqual([]);
        }
      })
  );
});
