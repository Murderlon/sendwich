import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload } from "puppy/client";
import type { S3Request, S3SignedRequest } from "puppy/client";
import { vi } from "vitest";

import { run, textFile, until } from "./fixtures.js";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const bucket = "https://photos.s3.us-east-1.amazonaws.com";

const serve = (answer: (index: number) => Response) => {
  const seen: Seen[] = [];

  vi.stubGlobal("fetch", (request: Request) =>
    request.text().then((body) => {
      seen.push({
        body,
        headers: Object.fromEntries(request.headers),
        method: request.method,
        url: request.url,
      });

      return answer(seen.length - 1);
    })
  );

  return seen;
};

const presigned = (request: S3Request): S3SignedRequest => ({
  url: `${bucket}/${request.key}?X-Amz-Signature=s3cret`,
});

const s3Error = (code: string, message: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message><RequestId>R1</RequestId></Error>`;

describe("s3Upload(...).upload", () => {
  it.effect(
    "PUTs each file to the URL sign returns with its type and the signed headers, and resolves with the key",
    () =>
      Effect.gen(function* uploadSigned() {
        const seen = serve(() => new Response(null, { status: 200 }));
        const signed: unknown[] = [];

        const photos = s3Upload<
          { readonly caption: string },
          { readonly album: string }
        >({
          key: ({ file, input, meta }) =>
            `${input.album}/${meta.caption ?? "none"}/${file.name}`,
          sign: (request, { file, input, meta, signal }) => {
            signed.push([request, file.name, input, meta, signal.aborted]);

            return Promise.resolve({
              headers: { "Content-Type": "image/png", "x-amz-acl": "private" },
              url: `${bucket}/${request.key}?X-Amz-Signature=s3cret`,
            });
          },
        });

        const outcome = yield* run(
          photos.upload,
          [textFile("a.txt", "text/plain", 3), textFile("b.bin", "", 2)],
          {
            input: { album: "trip" },
            meta: (file) => ({ caption: `about-${file.name}` }),
          }
        );

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          {
            key: "trip/about-a.txt/a.txt",
          },
          {
            key: "trip/about-b.bin/b.bin",
          },
        ]);
        expect(signed).toStrictEqual([
          [
            {
              contentType: "text/plain",
              key: "trip/about-a.txt/a.txt",
              operation: "putObject",
            },
            "a.txt",
            { album: "trip" },
            { caption: "about-a.txt" },
            false,
          ],
          [
            {
              contentType: "application/octet-stream",
              key: "trip/about-b.bin/b.bin",
              operation: "putObject",
            },
            "b.bin",
            { album: "trip" },
            { caption: "about-b.bin" },
            false,
          ],
        ]);
        expect(seen).toStrictEqual([
          {
            body: "xxx",
            headers: { "content-type": "image/png", "x-amz-acl": "private" },
            method: "PUT",
            url: `${bucket}/trip/about-a.txt/a.txt?X-Amz-Signature=s3cret`,
          },
          {
            body: "xx",
            headers: { "content-type": "image/png", "x-amz-acl": "private" },
            method: "PUT",
            url: `${bucket}/trip/about-b.bin/b.bin?X-Amz-Signature=s3cret`,
          },
        ]);
      })
  );

  it.effect(
    "passes each file's relativePath to key and sign, and null for a file added without a folder, so two files of one name upload to their own keys",
    () =>
      Effect.gen(function* uploadWithPaths() {
        serve(() => new Response(null, { status: 200 }));
        const signed: (string | null)[] = [];

        const outcome = yield* run(
          s3Upload({
            key: ({ file, relativePath }) =>
              relativePath ?? `loose/${file.name}`,
            sign: (request, { relativePath }) => {
              signed.push(relativePath);

              return presigned(request);
            },
          }).upload,
          [
            {
              file: textFile("a.txt", "text/plain"),
              relativePath: "trip/day-1/a.txt",
            },
            textFile("a.txt", "text/plain"),
          ]
        );

        expect([
          outcome.failed,
          outcome.completed.map(({ relativePath, result }) => [
            relativePath,
            result.key,
          ]),
          signed,
        ]).toStrictEqual([
          [],
          [
            ["trip/day-1/a.txt", "trip/day-1/a.txt"],
            [null, "loose/a.txt"],
          ],
          ["trip/day-1/a.txt", null],
        ]);
      })
  );

  it.live(
    "keeps one random key per file across retries, and makes three attempts by default",
    () =>
      Effect.gen(function* uploadRetried() {
        const seen = serve((index) =>
          index === 1
            ? new Response(null, { status: 200 })
            : new Response(s3Error("SlowDown", "Reduce your request rate."), {
                status: 503,
              })
        );

        const keys: string[] = [];

        const outcome = yield* run(
          s3Upload({
            sign: (request) => {
              keys.push(request.key);

              return presigned(request);
            },
          }).upload,
          [textFile("a.txt", "text/plain"), textFile("b.txt", "text/plain")]
        );

        const [first] = keys;
        const second = outcome.completed[0]?.result.key;

        expect(first).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/a\.txt$/u
        );
        expect(second).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/b\.txt$/u
        );
        expect(second?.split("/")[0]).not.toBe(first?.split("/")[0]);
        expect(
          outcome.failed.map(({ attempts, error, name }) => [
            name,
            attempts,
            error.code,
          ])
        ).toStrictEqual([["a.txt", 3, "server"]]);
        expect(keys).toStrictEqual([first, second, first, first]);
        expect(seen.map(({ url }) => url)).toStrictEqual(
          [first, second, first, first].map(
            (key) => `${bucket}/${key ?? ""}?X-Amz-Signature=s3cret`
          )
        );
      }),
    10_000
  );
});

const forbidden = (status: number, code: string, message: string) => ({
  body: s3Error(code, message),
  error: {
    code: "forbidden",
    data: s3Error(code, message),
    detail: `S3 refused the upload to ${bucket}/notes/a.txt with ${status} ${code}. ${message} Check that the sign option signs putObject (a PUT of the key) with the headers it returns, using current credentials that may write to the bucket.`,
    message: "You are not allowed to upload this file.",
    retryable: false,
  },
  status,
});

const refusals = [
  forbidden(400, "ExpiredToken", "The provided token has expired."),
  {
    body: "",
    error: {
      code: "forbidden",
      data: "",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 401. Check that the sign option signs putObject (a PUT of the key) with the headers it returns, using current credentials that may write to the bucket.`,
      message: "You are not allowed to upload this file.",
      retryable: false,
    },
    status: 401,
  },
  {
    body: s3Error(
      "EntityTooLarge",
      "Your proposed upload exceeds the maximum allowed size"
    ),
    error: {
      code: "too_large",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 400 EntityTooLarge. Your proposed upload exceeds the maximum allowed size Send a smaller file, or upload it in parts with the multipart option. One PUT to S3 takes at most 5 GB.`,
      message: "This file is too large to upload.",
      retryable: false,
    },
    status: 400,
  },
  {
    body: "",
    error: {
      code: "too_large",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 413. Send a smaller file, or upload it in parts with the multipart option. One PUT to S3 takes at most 5 GB.`,
      message: "This file is too large to upload.",
      retryable: false,
    },
    status: 413,
  },
  {
    body: s3Error("SlowDown", "Please reduce your request rate.").replace(
      "<Error>",
      '<Error xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
    ),
    error: {
      code: "server",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 200 SlowDown. Please reduce your request rate. Try again later.`,
      message: "The upload did not go through. Try again later.",
      retryable: true,
    },
    status: 200,
  },
  {
    body: s3Error(
      "AccessDenied",
      "&quot;notes/a&amp;b&quot; is &lt;locked&gt;."
    ),
    error: {
      code: "forbidden",
      data: s3Error(
        "AccessDenied",
        "&quot;notes/a&amp;b&quot; is &lt;locked&gt;."
      ),
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 403 AccessDenied. "notes/a&b" is <locked>. Check that the sign option signs putObject (a PUT of the key) with the headers it returns, using current credentials that may write to the bucket.`,
      message: "You are not allowed to upload this file.",
      retryable: false,
    },
    status: 403,
  },
  {
    body: s3Error(
      "RequestTimeout",
      "Your socket connection to the server was not read from or written to within the timeout period."
    ),
    error: {
      code: "timeout",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 400 RequestTimeout. Your socket connection to the server was not read from or written to within the timeout period. Try again.`,
      message: "The upload took too long. Try again.",
      retryable: true,
    },
    status: 400,
  },
  {
    body: "<html>Bad Gateway</html>",
    error: {
      code: "server",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 502. Try again later.`,
      message: "The upload did not go through. Try again later.",
      retryable: true,
    },
    status: 502,
  },
  {
    body: s3Error("NoSuchBucket", "The specified bucket does not exist"),
    error: {
      code: "server",
      detail: `S3 refused the upload to ${bucket}/notes/a.txt with 404 NoSuchBucket. The specified bucket does not exist Check that the sign option signs putObject (a PUT of the key) in an existing bucket.`,
      message: "The upload did not go through. Try again later.",
      retryable: false,
    },
    status: 404,
  },
] as const;

const noteKey = ({ file }: { readonly file: File }) => `notes/${file.name}`;

const notes = () => s3Upload({ key: noteKey, sign: presigned });

describe("a refused S3 upload", () => {
  it.effect.each(refusals)(
    "maps $status with $body to its error, keeping the signature out of the message",
    ({ body, error, status }) =>
      Effect.gen(function* uploadRefused() {
        serve(() => new Response(body, { status }));

        const uploader = notes().uploader({ retry: { attempts: 1 } });

        uploader.add([textFile("a.txt", "text/plain")]);

        const outcome = yield* run(uploader.upload);

        expect(outcome.failed.map((file) => file.error)).toStrictEqual([error]);
      })
  );

  it.effect(
    "fails network, retryable, naming the bucket's CORS rules when S3 never answers",
    () =>
      Effect.gen(function* uploadUnreachable() {
        vi.stubGlobal("fetch", () =>
          Promise.reject(new TypeError("Failed to fetch"))
        );

        const uploader = notes().uploader({ retry: { attempts: 1 } });

        uploader.add([textFile("a.txt", "text/plain")]);

        const outcome = yield* run(uploader.upload);

        expect(outcome.failed.map((file) => file.error)).toStrictEqual([
          {
            code: "network",
            detail: `S3 at ${bucket}/notes/a.txt could not be reached. Check the connection, and that the bucket's CORS rules list this origin in AllowedOrigins and allow Content-Type and the headers the sign option returns in AllowedHeaders.`,
            message:
              "The upload could not connect. Check your connection and try again.",
            retryable: true,
          },
        ]);
      })
  );
});

const signProblem = (detail: string) =>
  `puppy/client could not sign putObject of "notes/a.txt" with the sign option of s3Upload: ${detail}. Return { url, headers } with the URL presigned for a PUT of the key, and the headers it was signed with.`;

const refusedMessage = "The upload was refused. Check the file and try again.";

const keyProblem = (detail: string) =>
  `puppy/client could not name the S3 object for a.txt with the key option of s3Upload: ${detail}. Return a non-empty object key such as "photos/a.txt".`;

const credentialedUrlProblem: unknown = expect.stringMatching(
  /^puppy\/client cannot send a request to https:\/\/photos\.example\.com\/notes\/a\.txt: .+\. Check that the url has no user name or password and that every header name and value is valid\.$/u
);

describe("s3Upload's callbacks", () => {
  it.effect(
    "fails the file as forbidden with the text sign denies with, without retrying, and sends nothing to S3",
    () =>
      Effect.gen(function* signDenied() {
        const seen = serve(() => new Response(null, { status: 200 }));

        const sign = vi.fn((request: S3Request) =>
          request.key.startsWith("notes/b")
            ? { deny: "Your plan stores at most one note." }
            : presigned(request)
        );

        const outcome = yield* run(
          s3Upload({ key: ({ file }) => `notes/${file.name}`, sign }).upload,
          [textFile("a.txt", "text/plain"), textFile("b.txt", "text/plain")]
        );

        expect([
          outcome.completed.map(({ name }) => name),
          outcome.failed.map(({ attempts, error, name }) => [
            name,
            attempts,
            error,
          ]),
          sign.mock.calls.length,
          seen.map(({ url }) => new URL(url).pathname),
        ]).toStrictEqual([
          ["a.txt"],
          [
            [
              "b.txt",
              1,
              {
                code: "forbidden",
                data: { deny: "Your plan stores at most one note." },
                detail:
                  'The sign option of s3Upload denied putObject of "notes/b.txt": it returned { deny }, so puppy/client showed its text. Return { url, headers } to let the file upload.',
                message: "Your plan stores at most one note.",
                retryable: false,
              },
            ],
          ],
          2,
          ["/notes/a.txt"],
        ]);
      })
  );

  it.effect.each([
    {
      answer: "throws",
      detail: signProblem("the signing backend is down"),
      key: noteKey,
      sign: () => {
        throw new Error("the signing backend is down");
      },
    },
    {
      answer: "returns a relative url",
      detail: signProblem(
        "it did not return an object with an absolute url and string header values, or { deny } with the message to show"
      ),
      key: noteKey,
      sign: () => ({ url: "/notes/a.txt" }),
    },
    {
      answer: "returns a header name HTTP refuses",
      detail: signProblem(
        "a header name or value is not valid in an HTTP request"
      ),
      key: noteKey,
      sign: () => ({
        headers: { "bad header": "x" },
        url: `${bucket}/notes/a.txt`,
      }),
    },
    {
      answer: "returns a url with a user name and password",
      detail: credentialedUrlProblem,
      key: noteKey,
      sign: (request: S3Request) => ({
        url: `https://user:pass@photos.example.com/${request.key}`,
      }),
    },
  ])(
    "fails the file with server, not retryable, and sends nothing when sign $answer",
    ({ detail, key, sign }) =>
      Effect.gen(function* uploadMisconfigured() {
        const seen = serve(() => new Response(null, { status: 200 }));

        const outcome = yield* run(s3Upload({ key, sign }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(
          outcome.failed.map((file) => [file.attempts, file.error])
        ).toStrictEqual([
          [
            1,
            {
              code: "server",
              detail,
              message: "The upload did not go through. Try again later.",
              retryable: false,
            },
          ],
        ]);
        expect(seen).toStrictEqual([]);
      })
  );

  it.effect.each([
    {
      detail: keyProblem(
        "it did not return a non-empty key of well-formed Unicode without . or .. segments, which a URL cannot carry"
      ),
      key: () => "",
    },
    {
      detail: keyProblem(
        "it did not return a non-empty key of well-formed Unicode without . or .. segments, which a URL cannot carry"
      ),
      key: () => "notes/../secrets/a.txt",
    },
    {
      detail: keyProblem(
        "it did not return a non-empty key of well-formed Unicode without . or .. segments, which a URL cannot carry"
      ),
      key: () => "notes/\uD83D.txt",
    },
    {
      detail: keyProblem("no album"),
      key: () => {
        throw new Error("no album");
      },
    },
  ])(
    "fails the batch with server, not retryable, before signing anything: $detail",
    ({ detail, key }) =>
      Effect.gen(function* nameMisconfigured() {
        const seen = serve(() => new Response(null, { status: 200 }));
        const sign = vi.fn(presigned);

        const outcome = yield* run(s3Upload({ key, sign }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect([
          outcome.failed.map(({ error }) => error),
          sign.mock.calls,
          seen,
        ]).toStrictEqual([
          [
            {
              code: "server",
              detail,
              message: "The upload did not go through. Try again later.",
              retryable: false,
            },
          ],
          [],
          [],
        ]);
      })
  );

  it.effect(
    "fails the batch as bad_input before signing anything when key names two files of one batch the same key",
    () =>
      Effect.gen(function* duplicateKeys() {
        const seen = serve(() => new Response(null, { status: 200 }));
        const sign = vi.fn(presigned);

        const outcome = yield* run(
          s3Upload({ key: ({ file }) => `notes/${file.name}`, sign }).upload,
          [
            { file: textFile("a.txt", "text/plain"), relativePath: "x/a.txt" },
            textFile("b.txt", "text/plain"),
            { file: textFile("a.txt", "text/plain"), relativePath: "y/a.txt" },
          ]
        );

        const detail =
          'x/a.txt and y/a.txt would both upload to the key "notes/a.txt", so one would overwrite the other. Return a key from the key option of s3Upload that includes the file\'s relativePath or a random id, so each file in a batch gets its own key.';

        const error = {
          code: "bad_input",
          data: { code: "bad_input", detail, message: refusedMessage },
          detail,
          message: refusedMessage,
          retryable: false,
        };

        expect([
          outcome.failed.map((file) => [file.name, file.error]),
          sign.mock.calls,
          seen,
        ]).toStrictEqual([
          [
            ["a.txt", error],
            ["b.txt", error],
            ["a.txt", error],
          ],
          [],
          [],
        ]);
      })
  );

  it.effect(
    "names each file once, and uploads it to that key again when the uploader retries it",
    () =>
      Effect.gen(function* namedOnce() {
        const seen = serve((index) =>
          index === 0
            ? new Response(s3Error("AccessDenied", "Access Denied"), {
                status: 403,
              })
            : new Response(null, { status: 200 })
        );

        let named = 0;

        const uploader = s3Upload({
          key: ({ file }) => {
            named += 1;

            return `notes/${named}/${file.name}`;
          },
          sign: presigned,
        }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        uploader.retry(first.failed[0]?.id);

        yield* until(uploader, ({ status }) => status === "success");
        expect([
          named,
          seen.map(({ url }) => new URL(url).pathname),
          uploader.getSnapshot().files.map(({ status }) => status),
        ]).toStrictEqual([
          1,
          ["/notes/1/a.txt", "/notes/1/a.txt"],
          ["complete"],
        ]);
      }).pipe(Effect.scoped)
  );
});

describe("s3Upload options", () => {
  it.each([
    [
      {},
      "puppy s3Upload options are not valid: pass endpoint, the URL of an s3Handler route, or sign, to presign each S3 request yourself",
    ],
    [
      { endpoint: "/api/uploads", sign: presigned },
      "puppy s3Upload options are not valid: pass endpoint or sign, not both",
    ],
    [
      { endpoint: "/api/uploads", key: () => "a" },
      "puppy s3Upload options are not valid: leave key out with endpoint, because the authorize function of the s3Handler route names each object",
    ],
    [
      { headers: { authorization: "Bearer t" }, sign: presigned },
      "puppy s3Upload options are not valid: leave headers and credentials out with sign, because they go only to an s3Handler route, and sign returns the headers of each S3 request",
    ],
    [
      { credentials: "include", sign: presigned },
      "puppy s3Upload options are not valid: leave headers and credentials out with sign, because they go only to an s3Handler route, and sign returns the headers of each S3 request",
    ],
    [
      { key: "photos", sign: presigned },
      'puppy s3Upload options are not valid: Expected a function\n  at ["key"]',
    ],
    [
      { multipart: "auto", sign: presigned },
      'puppy s3Upload options are not valid: Expected a boolean or a function\n  at ["multipart"]',
    ],
  ])("throws a TypeError at construction for %j", (options, message) => {
    // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
    expect(() => s3Upload(options)).toThrow(new TypeError(message));
  });

  it.each([
    ["credentials", { credentials: "always", endpoint: "/api/uploads" }],
    ["endpoint", { endpoint: "" }],
    ["maxFiles", { maxFiles: 0, sign: presigned }],
  ])("throws a TypeError at construction naming %s", (name, options) => {
    // @ts-expect-error -- the test passes options a JavaScript caller could, which the types reject.
    const construct = () => s3Upload(options);

    expect(construct).toThrow(TypeError);
    expect(construct).toThrow(
      new RegExp(
        `^puppy s3Upload options are not valid: .+\\n  at \\["${name}"\\]$`,
        "u"
      )
    );
  });
});
