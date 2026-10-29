import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { constUndefined } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { httpUpload } from "puppy/client";
import type { Uploader, UploaderSnapshot, UploadProof } from "puppy/client";
import { vi } from "vitest";

import type { Json } from "#protocol";

import {
  httpStrategy,
  parseHttpOptions,
  readWith,
} from "../../src/client/http-upload.js";
import { defaultMessages } from "../../src/client/lifecycle.js";
import { openUploader } from "../../src/client/store.js";
import { transportFor } from "../../src/client/transport.js";

interface Part {
  readonly name: string;
  readonly value: string;
  readonly file: string | null;
}

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly parts: readonly Part[] | null;
  readonly body: string | null;
  readonly credentials: string;
}

const endpoint = "https://api.example.com/photos";

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the part reader only chains the file's text Promise
const partOf = ([name, value]: [string, string | File]): Promise<Part> =>
  Predicate.isString(value)
    ? Promise.resolve({ file: null, name, value })
    : value.text().then((text) => ({
        file: `${value.name} ${value.type} ${value.size}`,
        name,
        value: text,
      }));

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the reader only chains the request body's Promises
const seenOf = (request: Request): Promise<Seen> => {
  const multipart =
    request.headers.get("content-type")?.startsWith("multipart/form-data") ??
    false;

  const base = {
    credentials: request.credentials,
    headers: Object.fromEntries(
      [...request.headers].filter(([name]) => name !== "content-type")
    ),
    method: request.method,
    url: request.url,
  };

  return multipart
    ? request
        // oxlint-disable-next-line typescript/no-deprecated -- the test reads the multipart body the way a backend would, with the platform's own parser
        .formData()
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this step only gathers the part Promises
        .then((form) => Promise.all([...form.entries()].map(partOf)))
        .then((parts) => ({ ...base, body: null, parts }))
    : request.text().then((body) => ({ ...base, body, parts: null }));
};

type Answer = (seen: Seen, index: number) => Response | Promise<Response>;

const json = (status: number, body: Json) => Response.json(body, { status });

const serve = (answer: Answer) => {
  const seen: Seen[] = [];
  const types: (string | null)[] = [];

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the stub only chains the request reader's Promise into the answer
  const fetch = (request: Request) => {
    types.push(request.headers.get("content-type"));

    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the answer may be a Response or a Promise of one
    return seenOf(request).then((entry) => {
      seen.push(entry);

      return answer(entry, seen.length - 1);
    });
  };

  vi.stubGlobal("fetch", fetch);

  return { fetch, seen, types };
};

const run = <Args extends readonly unknown[], A>(
  call: (...args: Args) => Promise<A>,
  ...args: Args
): Effect.Effect<A> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the client's Promise to Effect
    () => call(...args)
  );

const until = <Result, Meta, Proof extends UploadProof>(
  uploader: Uploader<Result, Meta, Proof>,
  ready: (snapshot: UploaderSnapshot<Result, Meta, Proof>) => boolean
) =>
  Effect.gen(function* waitForSnapshot() {
    const reached =
      yield* Deferred.make<UploaderSnapshot<Result, Meta, Proof>>();

    const check = (snapshot: UploaderSnapshot<Result, Meta, Proof>) => {
      if (ready(snapshot)) {
        Deferred.doneUnsafe(reached, Effect.succeed(snapshot));
      }
    };

    const stop = uploader.subscribe(check);

    check(uploader.getSnapshot());

    return yield* Deferred.await(reached).pipe(
      Effect.ensuring(Effect.sync(stop))
    );
  });

const textFile = (name: string, type: string, size = 4) =>
  new File(["x".repeat(size)], name, { type });

const PhotoBody = Schema.Struct({ id: Schema.String });

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the reader only chains the body's Promise into the decoder
const photoOf = (response: Response): Promise<Photo> =>
  response.json().then(Schema.decodeUnknownPromise(PhotoBody));

describe("httpUpload(...).upload", () => {
  it.effect(
    "posts one multipart body per file with the fields before the file part, and resolves with the typed result and null identity",
    () =>
      Effect.gen(function* uploadMultipart() {
        const { seen } = serve((_seen, index) =>
          json(201, { id: `p${index}` })
        );

        const photos = httpUpload<Photo, Caption, Album>({
          fields: ({ file, input, meta }) => ({
            albumId: input.albumId,
            caption: meta.caption ?? "",
            name: file.name,
          }),
          result: photoOf,
          url: endpoint,
        });

        const outcome = yield* run(
          photos.upload,
          [textFile("a.png", "image/png"), textFile("b.png", "image/png")],
          {
            input: { albumId: "al1" },
            meta: (file) => ({ caption: `about ${file.name}` }),
          }
        );

        expect(
          outcome.completed.map(({ key, name, ref, result, url }) => ({
            key,
            name,
            ref,
            result,
            url,
          }))
        ).toStrictEqual([
          {
            key: null,
            name: "a.png",
            ref: null,
            result: { id: "p0" },
            url: null,
          },
          {
            key: null,
            name: "b.png",
            ref: null,
            result: { id: "p1" },
            url: null,
          },
        ]);
        expect(seen).toStrictEqual(
          ["a.png", "b.png"].map((name) => ({
            body: null,
            credentials: "same-origin",
            headers: {},
            method: "POST",
            parts: [
              { file: null, name: "albumId", value: "al1" },
              { file: null, name: "caption", value: `about ${name}` },
              { file: null, name: "name", value: name },
              { file: `${name} image/png 4`, name: "file", value: "xxxx" },
            ],
            url: endpoint,
          }))
        );
      })
  );

  it.effect(
    "sends the file alone as a raw body with its type as Content-Type, with the method it names",
    () =>
      Effect.gen(function* uploadRaw() {
        const { seen, types } = serve(() => json(200, { id: "r1" }));

        const notes = httpUpload({
          body: "raw",
          method: "PUT",
          url: `${endpoint}/r1`,
        });

        const outcome = yield* run(notes.upload, [
          textFile("notes.txt", "text/plain", 3),
        ]);

        expect(outcome.completed[0]?.result).toStrictEqual({ id: "r1" });
        expect(types).toStrictEqual(["text/plain"]);
        expect(seen).toStrictEqual([
          {
            body: "xxx",
            credentials: "same-origin",
            headers: {},
            method: "PUT",
            parts: null,
            url: `${endpoint}/r1`,
          },
        ]);
      })
  );

  it.effect(
    "names the file part with field and sends PATCH with credentials include",
    () =>
      Effect.gen(function* uploadNamedField() {
        const { seen } = serve(() => new Response(null, { status: 204 }));

        const files = httpUpload({
          credentials: "include",
          field: "upload",
          method: "PATCH",
          url: endpoint,
        });

        const outcome = yield* run(files.upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.completed[0]?.result).toBeNull();
        expect(
          seen.map(({ credentials, method, parts }) => ({
            credentials,
            method,
            names: parts?.map(({ name }) => name),
          }))
        ).toStrictEqual([
          { credentials: "include", method: "PATCH", names: ["upload"] },
        ]);
      })
  );

  it.effect(
    "resolves without a result option to the JSON body, else the text, else null",
    () =>
      Effect.gen(function* uploadUntyped() {
        const bodies = [
          new Response('{"id":"j1","tags":["a"]}', { status: 201 }),
          new Response("stored as /photos/7", { status: 200 }),
          new Response("", { status: 200 }),
          new Response(null, { status: 204 }),
        ];

        serve((_seen, index) => bodies[index] ?? new Response());

        const outcome = yield* run(
          httpUpload({ url: endpoint }).upload,
          ["a", "b", "c", "d"].map((name) => textFile(name, "text/plain"))
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { id: "j1", tags: ["a"] },
          "stored as /photos/7",
          null,
          null,
        ]);
      })
  );

  it.effect(
    "fails the file with server, not retryable, when result throws on a 2xx reply",
    () =>
      Effect.gen(function* uploadUnreadable() {
        const { seen } = serve(() => json(201, { id: 7 }));

        const strict = httpUpload({
          result: (): string => {
            throw new TypeError("id is not a string");
          },
          url: `${endpoint}?signature=s3cret`,
        });

        const outcome = yield* run(strict.upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(
          outcome.failed.map(({ attempts, error }) => ({ attempts, error }))
        ).toStrictEqual([
          {
            attempts: 1,
            error: {
              code: "server",
              message:
                "The upload endpoint https://api.example.com/photos answered 201, and the result option of httpUpload threw: id is not a string. Make result return the value for this response.",
              retryable: false,
            },
          },
        ]);
        expect(seen).toHaveLength(1);
      })
  );

  it.effect("sends one POST per file and no config GET or authorize POST", () =>
    Effect.gen(function* uploadThree() {
      const { seen } = serve(() => json(200, {}));

      yield* run(
        httpUpload({ url: endpoint }).upload,
        ["a", "b", "c"].map((name) => textFile(name, "text/plain"))
      );

      expect(seen.map(({ method, url }) => `${method} ${url}`)).toStrictEqual([
        `POST ${endpoint}`,
        `POST ${endpoint}`,
        `POST ${endpoint}`,
      ]);
    })
  );
});

const refusals = [
  {
    body: { message: "albumId is required" },
    error: {
      code: "bad_input",
      data: { message: "albumId is required" },
      message: "albumId is required",
      retryable: false,
    },
    status: 400,
  },
  {
    body: { error: "caption too long", field: "caption" },
    error: {
      code: "bad_input",
      data: { error: "caption too long", field: "caption" },
      message: "caption too long",
      retryable: false,
    },
    status: 422,
  },
  {
    body: null,
    error: {
      code: "forbidden",
      data: null,
      message:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). Check that the headers option sends the credentials the endpoint expects.",
      retryable: false,
    },
    status: 401,
  },
  {
    body: { reason: "not your album" },
    error: {
      code: "forbidden",
      data: { reason: "not your album" },
      message:
        "The upload endpoint https://api.example.com/photos refused the upload (status 403). Check that the headers option sends the credentials the endpoint expects.",
      retryable: false,
    },
    status: 403,
  },
  {
    body: null,
    error: {
      code: "timeout",
      message:
        "The upload endpoint https://api.example.com/photos timed out waiting for the upload (status 408). Try again.",
      retryable: true,
    },
    status: 408,
  },
  {
    body: null,
    error: {
      code: "too_large",
      message:
        "The upload endpoint https://api.example.com/photos refused the file as too large (status 413). Send a smaller file, or raise the endpoint's body size limit.",
      retryable: false,
    },
    status: 413,
  },
  {
    body: null,
    error: {
      code: "invalid_type",
      message:
        "The upload endpoint https://api.example.com/photos refused the file type (status 415). Send a type the endpoint accepts.",
      retryable: false,
    },
    status: 415,
  },
  {
    body: null,
    error: {
      code: "server",
      message:
        "The upload endpoint https://api.example.com/photos answered 429. Try again later.",
      retryable: true,
    },
    status: 429,
  },
  {
    body: { message: "disk full" },
    error: { code: "server", message: "disk full", retryable: true },
    status: 503,
  },
  {
    body: null,
    error: {
      code: "server",
      message:
        "The upload endpoint https://api.example.com/photos answered 404. Check that the url, method and body options match what the endpoint expects.",
      retryable: false,
    },
    status: 404,
  },
] as const;

describe("a refused standalone upload", () => {
  it.effect.each(refusals)(
    "maps status $status to its error, keeping the query string and header values out of the message",
    ({ body, error, status }) =>
      Effect.gen(function* uploadRefused() {
        const { seen } = serve(() =>
          body === null ? new Response(null, { status }) : json(status, body)
        );

        const guarded = httpUpload({
          headers: { authorization: "Bearer s3cret" },
          url: `${endpoint}?signature=s3cret`,
        });

        const outcome = yield* run(guarded.upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.failed.map((file) => file.error)).toStrictEqual([error]);
        expect(seen.map(({ headers }) => headers)).toStrictEqual([
          { authorization: "Bearer s3cret" },
        ]);
      })
  );

  it.effect("reads the message from errorMessage when it answers one", () =>
    Effect.gen(function* uploadExplained() {
      serve(
        () =>
          new Response("<h1>Quota exceeded</h1>", {
            headers: { "x-reason": "quota" },
            status: 507,
          })
      );

      const explained = httpUpload({
        // oxlint-disable-next-line typescript/promise-function-async -- the test proves errorMessage may answer with a Promise
        errorMessage: (response: Response) =>
          response
            .text()
            .then(
              (text) => `${response.headers.get("x-reason") ?? ""}: ${text}`
            ),
        url: endpoint,
      });

      const outcome = yield* run(explained.upload, [
        textFile("a.txt", "text/plain"),
      ]);

      expect(outcome.failed[0]?.error).toStrictEqual({
        code: "server",
        message: "quota: <h1>Quota exceeded</h1>",
        retryable: true,
      });
    })
  );

  it.effect(
    "fails network, retryable, naming CORS when the request never answers",
    () =>
      Effect.gen(function* uploadUnreachable() {
        vi.stubGlobal(
          "fetch",
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch only rejects like a browser's CORS failure
          () => Promise.reject(new TypeError("Failed to fetch"))
        );

        const outcome = yield* run(httpUpload({ url: endpoint }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.failed[0]?.error).toStrictEqual({
          code: "network",
          message:
            "The upload endpoint https://api.example.com/photos could not be reached. Check the connection, and that the endpoint allows this origin and the headers the headers option sends in its CORS headers.",
          retryable: true,
        });
      })
  );
});

describe("httpUpload(...).uploader", () => {
  it.live("makes one attempt by default", () =>
    Effect.gen(function* uploadOnce() {
      const { seen } = serve(() => json(503, {}));
      const uploader = httpUpload({ url: endpoint }).uploader();

      uploader.add([textFile("a.txt", "text/plain")]);

      const outcome = yield* run(uploader.upload);

      expect(
        outcome.failed.map(({ attempts, error }) => [attempts, error.retryable])
      ).toStrictEqual([[1, true]]);
      expect(seen).toHaveLength(1);
    })
  );

  it.live(
    "runs headers on every attempt and fields once, frozen across attempts, when retry.attempts asks for two",
    () =>
      Effect.gen(function* uploadTwice() {
        const { seen } = serve((_seen, index) =>
          index === 0 ? json(500, {}) : json(201, { id: "p1" })
        );

        let tokens = 0;
        let built = 0;

        const uploader = httpUpload({
          fields: () => {
            built += 1;

            return { built: String(built) };
          },
          // oxlint-disable-next-line typescript/promise-function-async -- the test proves the headers option may answer with a Promise
          headers: () => {
            tokens += 1;

            return Promise.resolve({ authorization: `Bearer t${tokens}` });
          },
          url: endpoint,
        }).uploader({ retry: { attempts: 2 } });

        uploader.add([textFile("a.txt", "text/plain")]);

        const outcome = yield* run(uploader.upload);

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { id: "p1" },
        ]);
        expect(
          seen.map(({ headers, parts }) => [
            headers.authorization,
            parts?.find(({ name }) => name === "built")?.value,
          ])
        ).toStrictEqual([
          ["Bearer t1", "1"],
          ["Bearer t2", "1"],
        ]);
      }),
    10_000
  );

  it.live(
    "hands headers and fields one random idempotency key per file, the same on every automatic and manual retry",
    () =>
      Effect.gen(function* uploadIdempotent() {
        const { seen } = serve((entry, index) =>
          index < 3 || entry.parts?.at(-1)?.file?.startsWith("b.txt") === true
            ? json(503, {})
            : json(201, { id: "p1" })
        );

        const uploader = httpUpload({
          fields: ({ idempotencyKey }) => ({ key: idempotencyKey }),
          headers: ({ idempotencyKey }) => ({
            "Idempotency-Key": idempotencyKey,
          }),
          url: endpoint,
        }).uploader({ retry: { attempts: 3 } });

        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        expect(first.failed.map(({ attempts }) => attempts)).toStrictEqual([3]);

        uploader.retry(first.failed[0]?.id);

        const second = yield* until(
          uploader,
          ({ files }) => files[0]?.status === "complete"
        );

        uploader.add([textFile("b.txt", "text/plain")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const third = yield* run(uploader.upload);

        const keys = seen.map(({ headers }) => headers["idempotency-key"]);
        const [key] = keys;

        expect(second.files[0]?.status).toBe("complete");
        expect(third.failed.map(({ name }) => name)).toStrictEqual(["b.txt"]);
        expect(keys.slice(0, 4)).toStrictEqual([key, key, key, key]);
        expect(key).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
        );
        expect(new Set(keys.slice(4))).toStrictEqual(new Set([keys[4]]));
        expect(keys[4]).not.toBe(key);
        expect(keys).toHaveLength(7);
        expect(
          seen.map(
            ({ parts }) => parts?.find(({ name }) => name === "key")?.value
          )
        ).toStrictEqual(keys);
      }),
    20_000
  );

  it.effect(
    "takes any file without declared restrictions and projects no limits into the config",
    () =>
      Effect.gen(function* addAnything() {
        const photos = httpUpload({ url: endpoint });
        const uploader = photos.uploader();

        uploader.add(
          Array.from({ length: 30 }, (_, index) =>
            textFile(`f${index}`, index % 2 === 0 ? "" : "application/zip", 9)
          )
        );

        const snapshot = yield* until(
          uploader,
          ({ files }) => files.length === 30
        );

        expect([
          snapshot.config,
          snapshot.accept,
          snapshot.rejections,
        ]).toStrictEqual([
          {
            accept: [],
            inputRequired: false,
            maxFiles: Number.POSITIVE_INFINITY,
          },
          [],
          [],
        ]);
        expect(photos.config).toStrictEqual(snapshot.config);
      })
  );

  it.effect(
    "matches accept by exact type without parameters, type/*, and case-insensitive extension, and a file without a type only by extension",
    () =>
      Effect.gen(function* addMixed() {
        const uploader = httpUpload({
          accept: ["image/*", ".HEIC", "Application/X-Custom"],
          maxFiles: 10,
          maxSize: "1KB",
          url: endpoint,
        }).uploader();

        const files = [
          textFile("IMG_1.heic", ""),
          textFile("IMG_2.HEIC", "image/heic"),
          textFile("data.bin", "application/x-custom; version=2"),
          textFile("photo.png", "image/png"),
          textFile("notes.txt", "text/plain"),
          textFile("image", ""),
          textFile("huge.png", "image/png", 1001),
        ];

        uploader.add(files);

        const snapshot = yield* until(
          uploader,
          ({ files: added, rejections }) =>
            added.length + rejections.length === files.length
        );

        expect(snapshot.files.map(({ name }) => name)).toStrictEqual([
          "IMG_1.heic",
          "IMG_2.HEIC",
          "data.bin",
          "photo.png",
        ]);
        expect(
          snapshot.rejections.map(({ message, reason }) => [reason, message])
        ).toStrictEqual([
          [
            "type",
            "notes.txt is not an accepted type. Accepted types: image/*, .heic, application/x-custom.",
          ],
          [
            "type",
            "image is not an accepted type. Accepted types: image/*, .heic, application/x-custom.",
          ],
          ["size", "huge.png is 1001 bytes, over the limit of 1000 bytes."],
        ]);
        expect([snapshot.accept, snapshot.config?.maxFiles]).toStrictEqual([
          ["image/*", ".heic", "application/x-custom"],
          10,
        ]);
      })
  );

  it.effect("words rejections with the messages option", () =>
    Effect.gen(function* addRefused() {
      const uploader = httpUpload({
        accept: ["image/*"],
        messages: { type: ({ file }) => `${file.name} is not a photo` },
        url: endpoint,
      }).uploader();

      uploader.add([textFile("notes.txt", "text/plain")]);

      const snapshot = yield* until(
        uploader,
        ({ rejections }) => rejections.length === 1
      );

      expect(snapshot.rejections.map(({ message }) => message)).toStrictEqual([
        "notes.txt is not a photo",
      ]);
    })
  );

  it.effect("takes a file without a type under */*", () =>
    Effect.gen(function* addUntyped() {
      const uploader = httpUpload({
        accept: ["*/*"],
        url: endpoint,
      }).uploader();

      uploader.add([textFile("README", "")]);

      const snapshot = yield* until(
        uploader,
        ({ files }) => files.length === 1
      );

      expect(snapshot.files.map(({ name }) => name)).toStrictEqual(["README"]);
    })
  );
});

describe("httpUpload options", () => {
  it.each([
    [
      { url: "" },
      'puppy httpUpload options are not valid: Expected a value with a length of at least 1\n  at ["url"]',
    ],
    [
      { accept: ["image"], url: endpoint },
      'puppy httpUpload options are not valid: "image" is not a MIME type, a type/* wildcard, "*/*" or a file extension such as ".heic".\n  at ["accept"][0]',
    ],
    [
      { accept: [], url: endpoint },
      'puppy httpUpload options are not valid: accept lists no types. Leave accept out to take files of any type.\n  at ["accept"]',
    ],
    [
      { body: "raw", fields: () => ({}), url: endpoint },
      'puppy httpUpload options are not valid: A raw body sends the file alone, so it has no form fields. Remove field and fields, or send a multipart body.\n  at ["fields"]',
    ],
    [
      { maxSize: "4 MB", url: endpoint },
      'puppy httpUpload options are not valid: "4 MB" is not a whole number of bytes. Write a byte count such as 4000000, or a size such as "4MB" (4,000,000 bytes) or "4MiB" (4,194,304 bytes).\n  at ["maxSize"]',
    ],
  ])("throws a TypeError at construction for %j", (options, message) => {
    // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
    expect(() => httpUpload(options)).toThrow(new TypeError(message));
  });
});

const stalls = {
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch hands back a Promise that settles only when the client aborts
  fetch: (request: Request): Promise<Response> => {
    stalls.started += 1;

    // oxlint-disable promise/avoid-new -- a request that never answers needs a Promise settled only by the abort signal
    // @effect-diagnostics-next-line newPromise:off -- the stalled request settles only from the request's abort signal
    return new Promise((_resolve, reject) => {
      request.signal.addEventListener(
        "abort",
        () => {
          reject(new Error("The client aborted the stalled request"));
        },
        { once: true }
      );
    });
    // oxlint-enable promise/avoid-new
  },
  started: 0,
};

describe("the standalone stall timeout", () => {
  it.effect(
    "fails the file with timeout, retryable, when nothing moves for the timeout",
    () =>
      Effect.gen(function* uploadStalled() {
        const settings = parseHttpOptions({ timeout: 5000, url: endpoint });

        const uploader = yield* openUploader({
          attempts: 1,
          autoUpload: false,
          concurrency: 3,
          ids: Ref.makeUnsafe(0),
          input: constUndefined,
          messages: defaultMessages,
          metaOf: () => ({}),
          strategy: httpStrategy(
            settings,
            readWith((response) => response.status),
            transportFor(stalls.fetch)
          ),
          transforms: [],
        });

        uploader.add([textFile("a.txt", "text/plain")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* Effect.repeat(Effect.yieldNow, {
          until: () => stalls.started === 1,
        });
        yield* TestClock.adjust("4999 millis");

        expect(uploader.getSnapshot().files[0]?.status).toBe("uploading");

        yield* TestClock.adjust("1 millis");

        const outcome = yield* Fiber.join(done);

        expect(outcome.failed.map(({ error }) => error)).toStrictEqual([
          {
            code: "timeout",
            message:
              "The upload stalled: nothing moved for 5000 ms. Check the connection and try again.",
            retryable: true,
          },
        ]);
      })
  );
});

const xhrOver = (fetch: (request: Request) => Promise<Response>) => {
  const sent: boolean[] = [];
  const loads: (() => void)[] = [];

  class FakeXhr {
    status = 0;
    responseText = "";
    withCredentials = false;
    responseHeaders = "";
    method = "";
    url = "";
    readonly listeners = new Map<string, (loaded: number) => void>();
    readonly headers = new Headers();
    readonly upload = {
      addEventListener: (
        type: "progress",
        listener: (event: { readonly loaded: number }) => void
      ) => {
        this.listeners.set(type, (loaded) => {
          listener({ loaded });
        });
      },
    };

    addEventListener(type: string, listener: () => void) {
      this.listeners.set(type, listener);
    }

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name: string, value: string) {
      this.headers.set(name, value);
    }

    getAllResponseHeaders() {
      return this.responseHeaders;
    }

    send(body: Blob | FormData) {
      sent.push(this.withCredentials);

      void fetch(
        new Request(this.url, {
          body,
          headers: this.headers,
          method: this.method,
        })
      )
        .then(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the fake hands the body's Promise on like a browser's XHR
          (response) => {
            this.status = response.status;
            this.responseHeaders = [...response.headers]
              .map(([name, value]) => `${name}: ${value}`)
              .join("\r\n");

            return response.text();
          }
        )
        .then((text) => {
          this.responseText = text;
          this.listeners.get("progress")?.(504);
          loads.push(() => this.listeners.get("load")?.(0));
        });
    }

    abort() {
      this.listeners.clear();
    }
  }

  vi.stubGlobal("XMLHttpRequest", FakeXhr);

  return { loads, sent };
};

describe("a standalone upload over XMLHttpRequest", () => {
  it.live(
    "clamps multipart progress to the file size, sets withCredentials for include, and hands the response headers to result",
    () =>
      Effect.gen(function* uploadWithXhr() {
        const { fetch } = serve(
          () =>
            new Response(null, {
              headers: { location: "/photos/p9" },
              status: 201,
            })
        );

        const { loads, sent } = xhrOver(fetch);
        const progress: (readonly [number, number])[] = [];

        const located = httpUpload({
          credentials: "include",
          result: (response: Response) => response.headers.get("location"),
          url: endpoint,
        });

        const uploading = yield* Effect.forkChild(
          run(located.upload, [textFile("a.txt", "text/plain")], {
            onProgress: ({ loaded, percent }) => {
              progress.push([loaded, percent]);
            },
          })
        );

        yield* Effect.repeat(Effect.sleep("5 millis"), {
          until: () => progress.length === 1,
        });
        loads[0]?.();

        const outcome = yield* Fiber.join(uploading);

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          "/photos/p9",
        ]);
        expect(progress[0]).toStrictEqual([4, 100]);
        expect(sent).toStrictEqual([true]);
      })
  );

  it.effect(
    "sends credentials omit to the page's own origin through fetch, which can leave cookies out",
    () =>
      Effect.gen(function* uploadWithoutCookies() {
        const { fetch, seen } = serve(() => json(200, {}));
        const { sent } = xhrOver(fetch);

        vi.stubGlobal("location", {
          href: "https://api.example.com/albums",
          origin: "https://api.example.com",
        });

        const cookieless = httpUpload({ credentials: "omit", url: "/photos" });

        const outcome = yield* run(cookieless.upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.completed).toHaveLength(1);
        expect(sent).toStrictEqual([]);
        expect(
          seen.map(({ credentials, url }) => [credentials, url])
        ).toStrictEqual([["omit", endpoint]]);
      })
  );
});
