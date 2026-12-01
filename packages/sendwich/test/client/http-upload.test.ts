import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { constUndefined } from "effect/Function";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import { httpUpload } from "sendwich/client";
import { vi } from "vitest";

import {
  advance,
  endpoint,
  fakeTime,
  gate,
  poll,
  receiver,
  run,
  textFile,
  until,
} from "./fixtures.js";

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

const partOf = ([name, value]: [string, string | File]): Promise<Part> =>
  Predicate.isString(value)
    ? Promise.resolve({ file: null, name, value })
    : value.text().then((text) => ({
        file: `${value.name} ${value.type} ${value.size}`,
        name,
        value: text,
      }));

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
        .then((form) => Promise.all([...form.entries()].map(partOf)))
        .then((parts) => ({ ...base, body: null, parts }))
    : request.text().then((body) => ({ ...base, body, parts: null }));
};

type Answer = (seen: Seen, index: number) => Response | Promise<Response>;

const json = (status: number, body: Schema.Json) =>
  Response.json(body, { status });

const serve = (answer: Answer) => {
  const seen: Seen[] = [];
  const types: (string | null)[] = [];

  const fetch = (request: Request) => {
    types.push(request.headers.get("content-type"));

    return seenOf(request).then((entry) => {
      seen.push(entry);

      return answer(entry, seen.length - 1);
    });
  };

  vi.stubGlobal("fetch", fetch);

  return { fetch, seen, types };
};

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

const albumPhotos = () =>
  httpUpload<Photo, Caption, Album>({
    fields: ({ file, input, meta }) => ({
      albumId: input.albumId,
      caption: meta.caption ?? "",
      name: file.name,
    }),
    url: endpoint,
  });

const afterBackoff = <A>(upload: () => Promise<A>) =>
  Effect.gen(function* settleAfterBackoff() {
    const done = yield* Effect.forkChild(run(upload));

    yield* Effect.repeat(advance(1000), {
      until: () => done.pollUnsafe() !== undefined,
    });

    return yield* Fiber.join(done);
  });

describe("httpUpload(...).upload", () => {
  it.effect(
    "posts one multipart body per file with the fields before the file part and no content-type of its own, and resolves with the typed result",
    () =>
      Effect.gen(function* uploadMultipart() {
        const { seen } = serve((_seen, index) =>
          json(201, { id: `p${index}` })
        );

        const batch = {
          input: { albumId: "al1" },
          meta: (file: File) => ({ caption: `about ${file.name}` }),
        };

        const outcome = yield* run(
          albumPhotos().upload,
          [textFile("a.png", "image/png"), textFile("b.png", "image/png")],
          batch
        );

        const xhr = receiver();

        yield* run(
          albumPhotos().upload,
          [textFile("a.png", "image/png")],
          batch
        );

        expect(
          outcome.completed.map(({ name, result }) => ({ name, result }))
        ).toStrictEqual([
          { name: "a.png", result: { id: "p0" } },
          { name: "b.png", result: { id: "p1" } },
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
        expect(xhr.sent.map(({ headers }) => headers)).toStrictEqual([{}]);
      })
  );

  it.effect(
    "sends each file to the url its url callback answers and with the fields its async fields callback answers, and fails only the file whose url callback threw",
    () =>
      Effect.gen(function* uploadPerFileUrl() {
        const { seen } = serve((_seen, index) =>
          json(201, { id: `p${index}` })
        );

        const outcome = yield* run(
          httpUpload<Photo, Caption>({
            fields: ({ meta }) =>
              Promise.resolve({ caption: meta.caption ?? "" }),
            method: "PUT",
            url: ({ file }) => {
              if (file.name === "lost.txt") {
                throw new Error("no folder for lost.txt");
              }

              return Promise.resolve(`${endpoint}/${file.name}`);
            },
          }).upload,
          ["a.txt", "lost.txt"].map((name) => textFile(name, "text/plain")),
          { meta: (file) => ({ caption: `about ${file.name}` }) }
        );

        expect({
          completed: outcome.completed.map(({ name, result }) => [
            name,
            result,
          ]),
          failed: outcome.failed.map(({ attempts, error, name }) => [
            name,
            attempts,
            error,
          ]),
          seen: seen.map(({ method, parts, url }) => [
            method,
            url,
            parts?.find(({ name }) => name === "caption")?.value,
          ]),
        }).toStrictEqual({
          completed: [["a.txt", { id: "p0" }]],
          failed: [
            [
              "lost.txt",
              1,
              {
                code: "server",
                detail:
                  'sendwich/client could not get the upload url from the url option of httpUpload: no folder for lost.txt. Return the url to send the file to, such as "/api/photos/" plus the file\'s name.',
                message: "This file could not be uploaded.",
                retryable: false,
              },
            ],
          ],
          seen: [["PUT", `${endpoint}/a.txt`, "about a.txt"]],
        });
      })
  );

  it.effect("fails the file when the url option returns an empty string", () =>
    Effect.gen(function* uploadWithoutUrl() {
      const { seen } = serve(() => json(201, { id: "p" }));

      const { failed } = yield* run(httpUpload({ url: () => "" }).upload, [
        textFile("a.txt", "text/plain"),
      ]);

      expect([failed.map(({ error }) => error), seen]).toStrictEqual([
        [
          {
            code: "server",
            detail:
              'sendwich/client could not get the upload url from the url option of httpUpload: it did not return a non-empty string. Return the url to send the file to, such as "/api/photos/" plus the file\'s name.',
            message: "This file could not be uploaded.",
            retryable: false,
          },
        ],
        [],
      ]);
    })
  );

  it.effect(
    "resolves with a reply nested 5,000 arrays deep as the parsed result",
    () =>
      Effect.gen(function* uploadDeepReply() {
        const depth = 5000;

        serve(
          () =>
            new Response(`${"[".repeat(depth)}1${"]".repeat(depth)}`, {
              headers: { "content-type": "application/json" },
              status: 201,
            })
        );

        const { completed } = yield* run(httpUpload({ url: endpoint }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        let levels = 0;
        let node: unknown = completed[0]?.result;

        while (Array.isArray(node)) {
          levels += 1;
          node = node.at(0);
        }

        expect([levels, node]).toStrictEqual([depth, 1]);
      })
  );

  it.effect(
    "passes each file's relativePath to fields and headers, and null for a file added without a folder",
    () =>
      Effect.gen(function* uploadWithPaths() {
        const { seen } = serve(() => json(201, { id: "p" }));

        const photos = httpUpload({
          fields: ({ file, relativePath }) => ({
            path: relativePath ?? `loose/${file.name}`,
          }),
          headers: ({ relativePath }) => ({
            "x-folder": relativePath?.split("/")[0] ?? "none",
          }),
          url: endpoint,
        });

        yield* run(photos.upload, [
          {
            file: textFile("a.png", "image/png"),
            relativePath: "trip/day-1/a.png",
          },
          textFile("b.png", "image/png"),
        ]);

        expect(
          seen.map(({ headers, parts }) => [
            headers["x-folder"],
            parts?.find(({ name }) => name === "path")?.value,
          ])
        ).toStrictEqual([
          ["trip", "trip/day-1/a.png"],
          ["none", "loose/b.png"],
        ]);
      })
  );

  it.effect(
    "sends the file alone as a raw body with its type as Content-Type, with the method it names",
    () =>
      Effect.gen(function* uploadRaw() {
        const { seen, types } = serve(() => json(200, { id: "r1" }));

        const raw = {
          body: "raw",
          method: "PUT",
          url: `${endpoint}/r1`,
        } as const;

        const outcome = yield* run(httpUpload(raw).upload, [
          textFile("notes.txt", "text/plain", 3),
        ]);

        const xhr = receiver();

        yield* run(httpUpload(raw).upload, [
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
        expect(
          xhr.sent.map(({ headers, method }) => [method, headers])
        ).toStrictEqual([["PUT", { "content-type": "text/plain" }]]);
      })
  );

  it.effect(
    "sends the method, file field and credentials it names, and resolves to the JSON body, else the text, else null",
    () =>
      Effect.gen(function* uploadUntyped() {
        const bodies = [
          new Response('{"id":"j1","tags":["a"]}', { status: 201 }),
          new Response("stored as /photos/7", { status: 200 }),
          new Response("", { status: 200 }),
          new Response(null, { status: 204 }),
        ];

        const { seen } = serve(
          (_seen, index) => bodies[index] ?? new Response()
        );

        const files = httpUpload({
          credentials: "include",
          field: "upload",
          method: "PATCH",
          url: endpoint,
        });

        const outcome = yield* run(
          files.upload,
          ["a", "b", "c", "d"].map((name) => textFile(name, "text/plain"))
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { id: "j1", tags: ["a"] },
          "stored as /photos/7",
          null,
          null,
        ]);
        expect(
          seen.map(({ credentials, method, parts }) => [
            credentials,
            method,
            parts?.map(({ name }) => name),
          ])
        ).toStrictEqual(
          Array.from({ length: 4 }, () => ["include", "PATCH", ["upload"]])
        );
      })
  );

  it.effect(
    "fails the file with server, not retryable, and sends nothing when headers throws",
    () =>
      Effect.gen(function* uploadWithoutHeaders() {
        const { seen } = serve(() => json(201, {}));

        const signedOut = httpUpload({
          headers: () => {
            throw new Error("the token store is down");
          },
          url: endpoint,
        });

        const outcome = yield* run(signedOut.upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect([
          outcome.failed.map(({ attempts, error }) => ({ attempts, error })),
          seen,
        ]).toStrictEqual([
          [
            {
              attempts: 1,
              error: {
                code: "server",
                detail:
                  "sendwich/client could not build request headers from the headers option of httpUpload: the token store is down. Return an object of header names to string values.",
                message: "This file could not be uploaded.",
                retryable: false,
              },
            },
          ],
          [],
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
      detail:
        'The upload endpoint https://api.example.com/photos refused the upload as bad input (status 400). Check the fields and the file the endpoint expects. To show the user a message of your own, answer { deny: "…" } or pass errorMessage. It said: albumId is required',
      message: "The upload was refused. Check the file and try again.",
      retryable: false,
    },
    status: 400,
  },
  {
    body: { error: "caption too long", field: "caption" },
    error: {
      code: "bad_input",
      data: { error: "caption too long", field: "caption" },
      detail:
        'The upload endpoint https://api.example.com/photos refused the upload as bad input (status 422). Check the fields and the file the endpoint expects. To show the user a message of your own, answer { deny: "…" } or pass errorMessage. It said: caption too long',
      message: "The upload was refused. Check the file and try again.",
      retryable: false,
    },
    status: 422,
  },
  {
    body: null,
    error: {
      code: "forbidden",
      data: null,
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). Check that the headers option sends the credentials the endpoint expects.",
      message: "You are not allowed to upload this file.",
      retryable: false,
    },
    status: 401,
  },
  {
    body: { reason: "not your album" },
    error: {
      code: "forbidden",
      data: { reason: "not your album" },
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 403). Check that the headers option sends the credentials the endpoint expects.",
      message: "You are not allowed to upload this file.",
      retryable: false,
    },
    status: 403,
  },
  {
    body: null,
    error: {
      code: "timeout",
      detail:
        "The upload endpoint https://api.example.com/photos timed out waiting for the upload (status 408). Try again.",
      message: "The upload took too long. Try again.",
      retryable: true,
    },
    status: 408,
  },
  {
    body: null,
    error: {
      code: "too_large",
      detail:
        "The upload endpoint https://api.example.com/photos refused the file as too large (status 413). Send a smaller file, or raise the endpoint's body size limit.",
      message: "This file is too large to upload.",
      retryable: false,
    },
    status: 413,
  },
  {
    body: null,
    error: {
      code: "invalid_type",
      detail:
        "The upload endpoint https://api.example.com/photos refused the file type (status 415). Send a type the endpoint accepts.",
      message: "This type of file is not accepted.",
      retryable: false,
    },
    status: 415,
  },
  {
    body: null,
    error: {
      code: "server",
      detail:
        "The upload endpoint https://api.example.com/photos answered 429. Try again later.",
      message: "The upload did not go through. Try again later.",
      retryable: true,
    },
    status: 429,
  },
  {
    body: { message: "disk full" },
    error: {
      code: "server",
      detail:
        'The upload endpoint https://api.example.com/photos answered 503. Try again later. To show the user a message of your own, answer { deny: "…" } or pass errorMessage. It said: disk full',
      message: "The upload did not go through. Try again later.",
      retryable: true,
    },
    status: 503,
  },
  {
    body: null,
    error: {
      code: "server",
      detail:
        "The upload endpoint https://api.example.com/photos answered 404. Check that the url, method and body options match what the endpoint expects.",
      message: "This file could not be uploaded.",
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
        detail:
          "The upload endpoint https://api.example.com/photos answered 507. Try again later.",
        message: "quota: <h1>Quota exceeded</h1>",
        retryable: true,
      });
    })
  );

  it.effect.each([
    {
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 403). It said: over quota",
      errorMessage: () => "Your plan is full. Delete a file first.",
      message: "Your plan is full. Delete a file first.",
      name: "drops the headers hint when errorMessage words a 403",
    },
    {
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 403). Check that the headers option sends the credentials the endpoint expects. The errorMessage option threw: the copy deck is missing, so sendwich showed its own message. Fix errorMessage, or return undefined to keep that message. It said: over quota",
      errorMessage: () => {
        throw new Error("the copy deck is missing");
      },
      message: "You are not allowed to upload this file.",
      name: "names errorMessage in detail when it throws",
    },
  ])("$name", ({ detail, errorMessage, message }) =>
    Effect.gen(function* uploadForbidden() {
      serve(() => json(403, { error: "over quota" }));

      const outcome = yield* run(
        httpUpload({ errorMessage, url: endpoint }).upload,
        [textFile("a.txt", "text/plain")]
      );

      expect(outcome.failed[0]?.error).toStrictEqual({
        code: "forbidden",
        data: { error: "over quota" },
        detail,
        message,
        retryable: false,
      });
    })
  );

  it.effect.each([
    {
      body: { deny: "Sign in to attach files." },
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). It said: Sign in to attach files.",
      message: "Sign in to attach files.",
      name: "shows the deny of a JSON refusal to the user",
      options: {},
    },
    {
      body: { deny: "Sign in to attach files." },
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). It said: Sign in to attach files.",
      message: "Your session ended. Sign in again.",
      name: "lets errorMessage word the refusal over deny",
      options: { errorMessage: () => "Your session ended. Sign in again." },
    },
    {
      body: { deny: "Sign in to attach files." },
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). It said: Sign in to attach files.",
      message: "Sign in to attach files.",
      name: "shows deny when errorMessage answers nothing",
      options: { errorMessage: constUndefined },
    },
    {
      body: { deny: "Sign in to attach files." },
      detail:
        "The upload endpoint https://api.example.com/photos refused the upload (status 401). The errorMessage option threw: the copy deck is missing, so sendwich showed the endpoint's deny. Fix errorMessage, or return undefined to keep that message. It said: Sign in to attach files.",
      message: "Sign in to attach files.",
      name: "names deny in detail when errorMessage throws",
      options: {
        errorMessage: () => {
          throw new Error("the copy deck is missing");
        },
      },
    },
    {
      body: { deny: "", message: "no session cookie" },
      detail:
        'The upload endpoint https://api.example.com/photos refused the upload (status 401). Check that the headers option sends the credentials the endpoint expects. To show the user a message of your own, answer { deny: "…" } or pass errorMessage. It said: no session cookie',
      message: "You are not allowed to upload this file.",
      name: "keeps its own message for an empty deny",
      options: {},
    },
  ])("$name", ({ body, detail, message, options }) =>
    Effect.gen(function* uploadDenied() {
      serve(() => json(401, body));

      const outcome = yield* run(
        httpUpload({ ...options, url: endpoint }).upload,
        [textFile("a.txt", "text/plain")]
      );

      expect(outcome.failed[0]?.error).toStrictEqual({
        code: "forbidden",
        data: body,
        detail,
        message,
        retryable: false,
      });
    })
  );

  it.effect(
    "fails network, retryable, naming CORS when the request never answers",
    () =>
      Effect.gen(function* uploadUnreachable() {
        vi.stubGlobal("fetch", () =>
          Promise.reject(new TypeError("Failed to fetch"))
        );

        const outcome = yield* run(httpUpload({ url: endpoint }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.failed[0]?.error).toStrictEqual({
          code: "network",
          detail:
            "The upload endpoint https://api.example.com/photos could not be reached. Check the connection, and that the endpoint allows this origin and the headers the headers option sends in its CORS headers.",
          message:
            "The upload could not connect. Check your connection and try again.",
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
    "runs url, headers and fields on every attempt, each with one random idempotency key per file that survives automatic and manual retries",
    () =>
      Effect.gen(function* uploadIdempotent() {
        yield* fakeTime;

        const { seen } = serve((entry, index) =>
          index < 3 || entry.parts?.at(-1)?.file?.startsWith("b.txt") === true
            ? json(503, {})
            : json(201, { id: "p1" })
        );

        let tokens = 0;
        let built = 0;
        const urls: string[] = [];

        const uploader = httpUpload({
          fields: ({ idempotencyKey }) => {
            built += 1;

            return { built: String(built), key: idempotencyKey };
          },
          headers: ({ idempotencyKey }) => {
            tokens += 1;

            return Promise.resolve({
              "Idempotency-Key": idempotencyKey,
              authorization: `Bearer t${tokens}`,
            });
          },
          url: ({ idempotencyKey }) => {
            urls.push(idempotencyKey);

            return endpoint;
          },
        }).uploader({ retry: { attempts: 3 } });

        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* afterBackoff(uploader.upload);

        expect(first.failed.map(({ attempts }) => attempts)).toStrictEqual([3]);

        uploader.retry(first.failed[0]?.id);
        yield* until(uploader, ({ files }) => files[0]?.status === "complete");
        uploader.add([textFile("b.txt", "text/plain")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const second = yield* afterBackoff(uploader.upload);

        const keys = seen.map(({ headers }) => headers["idempotency-key"]);
        const a = keys.at(0);
        const b = keys.at(4);

        expect(second.failed.map(({ name }) => name)).toStrictEqual(["b.txt"]);
        expect(a).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
        );
        expect(b).not.toBe(a);
        expect(
          seen.map(({ headers, parts }) => [
            headers.authorization,
            headers["idempotency-key"],
            parts?.find(({ name }) => name === "built")?.value,
            parts?.find(({ name }) => name === "key")?.value,
          ])
        ).toStrictEqual([
          ["Bearer t1", a, "1", a],
          ["Bearer t2", a, "2", a],
          ["Bearer t3", a, "3", a],
          ["Bearer t4", a, "4", a],
          ["Bearer t5", b, "5", b],
          ["Bearer t6", b, "6", b],
          ["Bearer t7", b, "7", b],
        ]);
        expect(urls).toStrictEqual([a, a, a, a, b, b, b]);
      })
  );
});

describe("httpUpload options", () => {
  it.each([
    [
      { accept: ["image"], url: endpoint },
      'sendwich httpUpload option accept is not valid: "image" is not a MIME type, a type/* wildcard, "*/*" or a file extension such as ".heic".',
    ],
    [
      { accept: [], url: endpoint },
      "sendwich httpUpload option accept is not valid: accept lists no types. Leave accept out to take files of any type.",
    ],
    [
      { body: "raw", fields: () => ({}), url: endpoint },
      "sendwich httpUpload options are not valid: a raw body sends the file alone, so it has no form fields. Remove field and fields, or send a multipart body",
    ],
    [
      { url: "" },
      'sendwich httpUpload option url is not a non-empty string or a function. Pass the endpoint URL, such as "/api/upload", or a function that returns the URL for each file.',
    ],
    [
      { method: "DELETE", url: endpoint },
      'sendwich httpUpload option method is not "PATCH", "POST" or "PUT". Pass the HTTP method the endpoint takes, such as "PUT".',
    ],
    [
      { body: "json", url: endpoint },
      'sendwich httpUpload option body is not "multipart" or "raw". Pass "multipart" to send the file in a form, or "raw" to send the file alone as the request body.',
    ],
    [
      { field: "", url: endpoint },
      'sendwich httpUpload option field is not a non-empty string. Pass the name of the form field the endpoint reads the file from, such as "file".',
    ],
    [
      { fields: 42, url: endpoint },
      "sendwich httpUpload option fields is not a function. Pass a function that returns the form fields to send with each file.",
    ],
    [
      { errorMessage: 42, url: endpoint },
      "sendwich httpUpload option errorMessage is not a function. Pass a function that returns the message to show when the endpoint refuses an upload.",
    ],
    [
      { credentials: "always", url: endpoint },
      'sendwich httpUpload option credentials is not "include" or "same-origin". Pass "include" to send cookies to an endpoint on another origin, or leave credentials out to send them only to the same origin.',
    ],
    [
      { timeout: 1.5, url: endpoint },
      "sendwich httpUpload option timeout is not a whole number of 1 or more. Pass the milliseconds a request may go without progress before it fails, such as 30000.",
    ],
    [
      { maxFiles: 0, url: endpoint },
      "sendwich httpUpload option maxFiles is not a whole number of 1 or more. Pass the most files one upload takes, such as 10.",
    ],
  ])("throws a TypeError at construction for %j", (options, message) => {
    // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
    expect(() => httpUpload(options)).toThrow(new TypeError(message));
  });
});

describe("the standalone stall timeout", () => {
  it.live(
    "fails the file with timeout, retryable, when nothing moves for the timeout",
    () =>
      Effect.gen(function* uploadStalled() {
        yield* fakeTime;

        const backend = receiver(() => "hold");

        const uploader = httpUpload({
          timeout: 5000,
          url: endpoint,
        }).uploader();

        uploader.add([textFile("a.txt", "text/plain")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => backend.open().length === 1);
        yield* advance(4999);

        expect(uploader.getSnapshot().files[0]?.status).toBe("uploading");

        yield* advance(1);

        const outcome = yield* Fiber.join(done);

        expect(outcome.failed.map(({ error }) => error)).toStrictEqual([
          {
            code: "timeout",
            detail:
              "The upload stalled: nothing moved for 5000 ms, the timeout option. Check the connection, or raise timeout.",
            message: "The upload took too long. Try again.",
            retryable: true,
          },
        ]);
      })
  );

  it.live(
    "lets an upload with no XMLHttpRequest take longer than the timeout, because fetch reports no progress to time",
    () =>
      Effect.gen(function* uploadSlowly() {
        yield* fakeTime;

        const answered = gate<Response>();
        let requested = false;

        vi.stubGlobal("fetch", () => {
          requested = true;

          return answered.promise;
        });

        const uploading = yield* Effect.forkChild(
          run(
            httpUpload({ timeout: 5000, url: endpoint }).upload,
            [textFile("a.txt", "text/plain")],
            { retry: { attempts: 1 } }
          )
        );

        yield* poll(() => requested);
        yield* advance(6000);
        answered.open(json(201, { id: "p1" }));

        const outcome = yield* Fiber.join(uploading);

        expect([
          outcome.completed.map(({ result }) => result),
          outcome.failed.map(({ error }) => error.code),
        ]).toStrictEqual([[{ id: "p1" }], []]);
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
        .then((response) => {
          this.status = response.status;
          this.responseHeaders = [...response.headers]
            .map(([name, value]) => `${name}: ${value}`)
            .join("\r\n");

          return response.text();
        })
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
    "clamps multipart progress to the file size, sets withCredentials for include, and resolves to the body the endpoint answered",
    () =>
      Effect.gen(function* uploadWithXhr() {
        const { fetch } = serve(() => json(201, { id: "p9" }));

        const { loads, sent } = xhrOver(fetch);
        const progress: (readonly [number, number])[] = [];

        const located = httpUpload({
          credentials: "include",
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
          { id: "p9" },
        ]);
        expect(progress[0]).toStrictEqual([4, 100]);
        expect(sent).toStrictEqual([true]);
      })
  );
});
