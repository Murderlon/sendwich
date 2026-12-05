import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type {
  ReadOptions,
  S3HandlerOptions,
  StandardSchemaV1,
  Uploaded,
} from "sendwich/server";
import { s3Bucket, s3Handler, UploadRefusedError } from "sendwich/server";
import { afterEach, vi } from "vitest";

import {
  openResponse,
  signedRequestOf,
  startResponse,
} from "../../src/client/s3-replies.js";
import type {
  EndpointRequest,
  StartRequest,
} from "../../src/protocol/types.js";
import { advance, fakeTime, gate, quiet } from "../client/fixtures.js";

type Claim = StartRequest["files"][number];

const bucketOptions = {
  credentials: {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  },
  endpoint: "https://photos.s3.us-east-1.amazonaws.com",
  region: "us-east-1",
};

const bucket = s3Bucket(bucketOptions);

const secret = "a test secret that is at least 32 bytes long";

const photo: Claim = {
  name: "me.png",
  relativePath: null,
  size: 10,
  type: "image/png",
};

const avatars = (
  overrides: Partial<S3HandlerOptions<undefined, undefined, unknown>> = {}
) =>
  s3Handler({
    accept: ["image/*"],
    authorize: () => ({
      key: (file) => `avatars/user-1/${file.name}`,
      owner: "user-1",
    }),
    bucket,
    maxFiles: 2,
    maxSize: "1MB",
    name: "avatars",
    secret,
    ...overrides,
  });

type Body = EndpointRequest | { readonly raw: string };

const unlimited = (
  overrides: Partial<S3HandlerOptions<undefined, undefined, unknown>> = {}
) =>
  s3Handler({
    authorize: () => ({ key: (file) => `files/${file.name}`, owner: "user-1" }),
    bucket,
    name: "files",
    secret,
    ...overrides,
  });

const requestOf = (body: Body) =>
  new Request("https://app.example.com/api/uploads", {
    body: "raw" in body ? body.raw : JSON.stringify(body),
    method: "POST",
  });

const answer = (response: Response) =>
  Effect.promise(() =>
    response.json().then(Schema.decodeUnknownPromise(Schema.Json))
  ).pipe(Effect.map((json) => ({ json, status: response.status })));

const post = (handler: (request: Request) => Promise<Response>, body: Body) =>
  Effect.promise(() => handler(requestOf(body))).pipe(Effect.flatMap(answer));

const settled = <A>(promise: () => Promise<A>) =>
  Effect.promise(promise).pipe(
    Effect.exit,
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit.value
    )
  );

const thrown = (handler: (request: Request) => Promise<Response>, body: Body) =>
  settled(() => handler(requestOf(body)));

const streamed = (chunks: number) => {
  const chunkBytes = 64 * 1024;
  const read = { bytes: 0, canceled: false };

  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      read.canceled = true;
    },
    pull: (controller) => {
      if (read.bytes === chunks * chunkBytes) {
        controller.close();

        return;
      }

      read.bytes += chunkBytes;
      controller.enqueue(new Uint8Array(chunkBytes).fill(32));
    },
  });

  return { body, read };
};

const grantOf = Effect.fnUntraced(function* grantOf(
  handler: (request: Request) => Promise<Response>,
  file: Claim = photo
) {
  const { json } = yield* post(handler, { files: [file], type: "start" });

  const { files } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      files: Schema.Tuple([Schema.Struct({ grant: Schema.String })]),
    })
  )(json).pipe(Effect.orDie);

  return files[0].grant;
});

const s3Calls: string[] = [];

const s3Replies = (reply: () => Response) => {
  s3Calls.length = 0;

  vi.stubGlobal("fetch", (input: URL, init: RequestInit) => {
    const url = new URL(input);

    const type = new Headers(init.headers).get("content-type") ?? "";

    s3Calls.push(
      `${init.method ?? "GET"} ${url.pathname}?${[...url.searchParams.keys()].filter((name) => !name.startsWith("X-Amz")).join("&")} ${type} ${url.searchParams.get("X-Amz-SignedHeaders") ?? ""}`
    );

    return Promise.resolve(reply());
  });
};

const created = () =>
  new Response(
    "<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>"
  );

const openedOf = Effect.fnUntraced(function* openedOf(
  handler: (request: Request) => Promise<Response>,
  file: Claim = photo
) {
  const grant = yield* grantOf(handler, file);

  s3Replies(created);

  const { json } = yield* post(handler, { grant, type: "open" });

  const opened = yield* Effect.fromOption(openResponse(json)).pipe(
    Effect.orDie
  );

  return opened.grant;
});

const signedOf = (json: Schema.Json) =>
  Effect.fromOption(signedRequestOf(json)).pipe(Effect.orDie);

afterEach(() => {
  vi.unstubAllGlobals();
});

const inFolder = (relativePath: string | null, name = "me.png"): Claim => ({
  ...photo,
  name,
  relativePath,
});

const notInFolder = (relativePath: string) =>
  `relativePath ${JSON.stringify(relativePath.slice(0, 80))} is not a path inside the dropped folder. Add the file with a relativePath of at most 1024 characters such as "trip/day-1/photo.jpg", without a leading "/" and without empty, "." or ".." segments.`;

const tooLong =
  'relativePath is longer than 1024 characters, counting each Unicode code point once. Add the file with a relativePath of at most 1024 characters, such as "trip/day-1/photo.jpg".';

const refusedMessage = "The upload was refused. Check the file and try again.";

const deniedBody = (message: string) => ({
  code: "forbidden",
  detail:
    "authorize on the s3Handler route avatars returned { deny }, so the route refused the batch. Return { owner, key } to let it upload.",
  message,
});

describe("s3Handler start", () => {
  it.effect(
    "splits a file into 200 parts, at least 5 MiB and at most 5 GiB each",
    () =>
      Effect.gen(function* startLargeUploads() {
        const { json } = yield* post(unlimited(), {
          files: [
            {
              name: "clip.mp4",
              relativePath: null,
              size: 500 * 1024 ** 2,
              type: "video/mp4",
            },
            {
              name: "film.mp4",
              relativePath: null,
              size: 5 * 1024 ** 3,
              type: "video/mp4",
            },
            {
              name: "archive.tar",
              relativePath: null,
              size: 5 * 1024 ** 4,
              type: "",
            },
          ],
          type: "start",
        });

        const { files } = yield* Effect.fromOption(startResponse(json)).pipe(
          Effect.orDie
        );

        expect(files.map(({ partSize }) => partSize)).toStrictEqual([
          5_242_880, 26_843_546, 5_368_709_120,
        ]);
      })
  );

  it.effect.each([
    {
      answered: { deny: "Please sign in" },
      message: "Please sign in",
      name: "a deny",
    },
    {
      answered: { deny: "Banned", key: () => "a" },
      message: "Banned",
      name: "both a key and a deny",
    },
  ])(
    "answers 403 forbidden with the message authorize denies with, when it returns $name",
    ({ answered, message }) =>
      Effect.gen(function* deny() {
        const handler = avatars({
          // SAFETY: the test sends the shape a JavaScript caller could return.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
          authorize: () => answered as never,
        });

        expect(
          yield* post(handler, { files: [photo], type: "start" })
        ).toStrictEqual({
          json: deniedBody(message),
          status: 403,
        });
      })
  );

  it.effect("passes the request and the route's context to authorize", () =>
    Effect.gen(function* withContext() {
      const handler = s3Handler({
        authorize: ({ request }, locals: { readonly user: string | null }) =>
          locals.user === null || request.headers.get("authorization") === null
            ? { deny: "Please sign in" }
            : {
                key: () => `avatars/${locals.user}/me.png`,
                owner: locals.user,
              },
        bucket,
        name: "avatars",
        secret,
      });

      const answered = (
        user: string | null,
        headers: Readonly<Record<string, string>>
      ) =>
        Effect.promise(() =>
          handler(
            new Request(requestOf({ files: [photo], type: "start" }), {
              headers,
            }),
            { user }
          )
        ).pipe(Effect.flatMap(answer));

      expect(
        (yield* answered(null, { authorization: "Bearer t" })).json
      ).toStrictEqual(deniedBody("Please sign in"));
      expect((yield* answered("user-2", {})).json).toStrictEqual(
        deniedBody("Please sign in")
      );
      expect(
        (yield* answered("user-2", { authorization: "Bearer t" })).json
      ).toMatchObject({
        files: [{ key: "avatars/user-2/me.png" }],
      });
    })
  );

  it.effect(
    "parses the input with the input schema before authorize sees it",
    () =>
      Effect.gen(function* parseInput() {
        const authorize = vi.fn(
          ({ input }: { readonly input: { readonly projectId: number } }) => ({
            key: () => `projects/${input.projectId + 1}/file`,
            owner: "user-1",
          })
        );

        const handler = s3Handler({
          authorize,
          bucket,
          input: Schema.toStandardSchemaV1(
            Schema.Struct({ projectId: Schema.NumberFromString })
          ),
          name: "projects",
          secret,
        });

        expect(
          (yield* post(handler, {
            files: [photo],
            input: { projectId: "42" },
            type: "start",
          })).json
        ).toMatchObject({ files: [{ key: "projects/43/file" }] });

        expect(
          yield* post(handler, {
            files: [photo],
            input: { projectId: 42 },
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "bad_input",
            detail:
              "The upload input is not valid: projectId: Expected string. Pass input that matches the input schema of this route.",
            issues: [
              { file: null, message: "Expected string", path: ["projectId"] },
            ],
            message: "Some details for this upload are missing or not valid.",
          },
          status: 400,
        });
        expect(authorize).toHaveBeenCalledTimes(1);
      })
  );

  it.effect.each([
    {
      files: [
        {
          name: "huge.png",
          relativePath: null,
          size: 1_000_001,
          type: "image/png",
        },
      ] as const,
      json: {
        code: "too_large",
        detail:
          "huge.png is 1,000,001 bytes, over the limit of 1,000,000 bytes. Upload a smaller file.",
        message: "This file is too large to upload.",
      },
      name: "a file over maxSize by a byte",
    },
    {
      files: [
        {
          name: "huge.png",
          relativePath: null,
          size: 2_500_000,
          type: "image/png",
        },
      ] as const,
      json: {
        code: "too_large",
        detail:
          "huge.png is 2.5 MB, over the limit of 1 MB. Upload a smaller file.",
        message: "This file is too large to upload.",
      },
      name: "a file over maxSize",
    },
    {
      files: [
        { name: "notes.txt", relativePath: null, size: 4, type: "text/plain" },
      ] as const,
      json: {
        code: "invalid_type",
        detail:
          'notes.txt has the type "text/plain", and this route accepts image/*. Upload a file of an accepted type.',
        message: "This type of file is not accepted.",
      },
      name: "a file of a type accept leaves out",
    },
    {
      files: [photo, photo, photo] as const,
      json: {
        code: "bad_input",
        detail:
          "The upload has 3 files, and this route takes at most 2 at once. Upload fewer files.",
        message: "The upload was refused. Check the file and try again.",
      },
      name: "more files than maxFiles",
    },
    {
      files: [
        {
          name: "huge.bin",
          relativePath: null,
          size: 5 * 1024 ** 4 + 1,
          type: "image/png",
        },
      ] as const,
      json: {
        code: "too_large",
        detail: `huge.bin is ${5 * 1024 ** 4 + 1} bytes, and S3 stores objects of at most ${5 * 1024 ** 4} bytes (5 TiB). Upload a smaller file.`,
        message: "This file is too large to upload.",
      },
      name: "a start over 5 TiB at a route without maxSize",
      route: unlimited,
    },
  ])(
    "refuses $name with 400 before authorize runs",
    ({ files, json, route = avatars }) =>
      Effect.gen(function* refuseFiles() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        expect(
          yield* post(route({ authorize }), { files, type: "start" })
        ).toStrictEqual({ json, status: 400 });
        expect(authorize).not.toHaveBeenCalled();
      })
  );

  it.effect.each([
    {
      body: { raw: "files=me.png" },
      detail: "the body is not JSON",
      name: "a body that is not JSON",
    },
    {
      body: { raw: JSON.stringify({ files: [], type: "start" }) },
      detail: 'Missing key\n  at ["files"][0]',
      name: "a start with no files",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [{ ...photo, name: "\uD83D.png" }],
          type: "start",
        }),
      },
      detail:
        'name "\\ud83d.png" holds a lone UTF-16 surrogate, which no URL can carry. Send the name as well-formed Unicode text.\n  at ["files"][0]["name"]',
      name: "a file name with a lone UTF-16 surrogate",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [{ ...photo, relativePath: "trip/\uDCF7.png" }],
          type: "start",
        }),
      },
      detail:
        'relativePath "trip/\\udcf7.png" holds a lone UTF-16 surrogate, which no URL can carry. Send the relativePath as well-formed Unicode text.\n  at ["files"][0]["relativePath"]',
      name: "a relativePath with a lone UTF-16 surrogate",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("/trip/me.png")],
          type: "start",
        }),
      },
      detail: `${notInFolder("/trip/me.png")}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with a leading slash",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("trip//me.png")],
          type: "start",
        }),
      },
      detail: `${notInFolder("trip//me.png")}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with an empty segment",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("trip/../me.png")],
          type: "start",
        }),
      },
      detail: `${notInFolder("trip/../me.png")}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with a .. segment",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("./me.png")],
          type: "start",
        }),
      },
      detail: `${notInFolder("./me.png")}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with a . segment",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("")],
          type: "start",
        }),
      },
      detail: `${notInFolder("")}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with an empty path",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("a".repeat(1025))],
          type: "start",
        }),
      },
      detail: `${tooLong}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with over 1024 characters",
    },
    {
      body: {
        raw: JSON.stringify({
          files: [inFolder("📷".repeat(1025))],
          type: "start",
        }),
      },
      detail: `${tooLong}\n  at ["files"][0]["relativePath"]`,
      name: "a relativePath with over 1024 characters outside the Basic Multilingual Plane",
    },
  ])(
    "refuses $name with 400 bad_input before authorize runs",
    ({ body, detail }) =>
      Effect.gen(function* refuseBody() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        expect(yield* post(avatars({ authorize }), body)).toStrictEqual({
          json: {
            code: "bad_input",
            detail: `sendwich/server could not read this request: ${detail}. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`,
            message: "The upload was refused. Check the file and try again.",
          },
          status: 400,
        });
        expect(authorize).not.toHaveBeenCalled();
      })
  );

  it.effect(
    "stops reading a body streamed past 16 MiB and answers 413 bad_input before authorize runs",
    () =>
      Effect.gen(function* largeBody() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        const { body, read } = streamed(320);

        const answered = yield* Effect.promise(() =>
          avatars({ authorize })(
            new Request("https://app.example.com/api/uploads", {
              body,
              duplex: "half",
              method: "POST",
            })
          )
        ).pipe(Effect.flatMap(answer));

        expect([answered, read.canceled]).toStrictEqual([
          {
            json: {
              code: "bad_input",
              detail:
                "sendwich/server stopped reading the request body past 16777216 bytes (16 MiB). s3Upload sends every file of a batch in one request, so only a batch of tens of thousands of files, or thousands with large meta, reaches this. Upload fewer files at once, or keep meta small.",
              message: "The upload was refused. Check the file and try again.",
            },
            status: 413,
          },
          true,
        ]);
        expect(read.bytes).toBeLessThan(17 * 1024 ** 2);
        expect(authorize).not.toHaveBeenCalled();
      })
  );

  it.effect("reads a body of exactly 16 MiB", () =>
    Effect.gen(function* fullBody() {
      const sent = JSON.stringify({ files: [photo], type: "start" });

      const { json, status } = yield* post(avatars(), {
        raw: `${sent}${" ".repeat(16 * 1024 ** 2 - sent.length)}`,
      });

      expect([status, json]).toMatchObject([
        200,
        { files: [{ key: "avatars/user-1/me.png" }] },
      ]);
    })
  );

  it.effect(
    "answers 400 bad_input for a start request followed by a cut-off UTF-8 character, before authorize runs",
    () =>
      Effect.gen(function* cutOffCharacter() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        const sent = new TextEncoder().encode(
          JSON.stringify({ files: [photo], type: "start" })
        );

        const answered = yield* Effect.promise(() =>
          avatars({ authorize })(
            new Request("https://app.example.com/api/uploads", {
              body: new Uint8Array([...sent, 0xe2]),
              method: "POST",
            })
          )
        ).pipe(Effect.flatMap(answer));

        expect([
          answered.status,
          answered.json,
          authorize.mock.calls.length,
        ]).toMatchObject([400, { code: "bad_input" }, 0]);
      })
  );

  it.effect(
    "answers 400 bad_input when the request body breaks off while it reads, before authorize runs",
    () =>
      Effect.gen(function* brokenBody() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        const answered = yield* Effect.promise(() =>
          avatars({ authorize })(
            new Request("https://app.example.com/api/uploads", {
              body: new ReadableStream<Uint8Array>({
                pull: (controller) => {
                  controller.error(new Error("aborted"));
                },
              }),
              duplex: "half",
              method: "POST",
            })
          )
        ).pipe(Effect.flatMap(answer));

        expect(answered).toStrictEqual({
          json: {
            code: "bad_input",
            detail:
              "sendwich/server could not read this request: the body broke off while it was read. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.",
            message: "The upload was refused. Check the file and try again.",
          },
          status: 400,
        });
        expect(authorize).not.toHaveBeenCalled();
      })
  );

  it.effect.each([
    { key: "", name: "an empty key" },
    { key: "avatars/../secrets", name: "a key with a .. segment" },
    { key: "avatars/\uD83D.png", name: "a key with a lone UTF-16 surrogate" },
  ])("throws a TypeError when the key function returns $name", ({ key }) =>
    Effect.gen(function* badKey() {
      const failure = yield* thrown(
        avatars({ authorize: () => ({ key: () => key, owner: "user-1" }) }),
        { files: [photo], type: "start" }
      );

      expect(failure).toStrictEqual(
        new TypeError(
          `sendwich s3Handler: the key function returned ${JSON.stringify(key)} for me.png. Return a non-empty object key of well-formed Unicode without . or .. segments, such as "avatars/<user id>/<random id>".`
        )
      );
    })
  );
});

describe("s3Handler sign", () => {
  it.effect(
    "presigns a PUT of the granted key that signs its length and type, and answers the headers to send",
    () =>
      Effect.gen(function* signPut() {
        const handler = avatars();
        const grant = yield* grantOf(handler);

        const { json, status } = yield* post(handler, {
          grant,
          operation: "putObject",
          type: "sign",
        });

        const signed = yield* signedOf(json);
        const url = new URL(signed.url);

        expect(status).toBe(200);
        expect(signed.headers).toStrictEqual({ "content-type": "image/png" });
        expect(`${url.origin}${url.pathname}`).toBe(
          `${bucketOptions.endpoint}/avatars/user-1/me.png`
        );
        expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
          "content-length;content-type;host"
        );
      })
  );

  it.effect.each([
    {
      headers: {},
      operation: {
        operation: "uploadPart",
        partNumber: 1,
        uploadId: "up-1",
      } as const,
      query: { partNumber: "1", uploadId: "up-1" },
      signedHeaders: "content-length;host",
    },
    {
      headers: {},
      operation: {
        operation: "completeMultipartUpload",
        uploadId: "up-1",
      } as const,
      query: { uploadId: "up-1" },
      signedHeaders: "host",
    },
    {
      headers: {},
      operation: {
        operation: "abortMultipartUpload",
        uploadId: "up-1",
      } as const,
      query: { uploadId: "up-1" },
      signedHeaders: "host",
    },
  ])(
    "presigns $operation.operation of the opened upload",
    ({ headers, operation, query, signedHeaders }) =>
      Effect.gen(function* signOperation() {
        const handler = avatars();
        const grant = yield* openedOf(handler);

        const { json } = yield* post(handler, {
          grant,
          type: "sign",
          ...operation,
        });

        const signed = yield* signedOf(json);
        const url = new URL(signed.url);

        expect(url.pathname).toBe("/avatars/user-1/me.png");
        expect(
          Object.fromEntries(
            [...url.searchParams].filter(([name]) => !name.startsWith("X-Amz"))
          )
        ).toStrictEqual(query);
        expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(signedHeaders);
        expect(signed.headers).toStrictEqual(headers);
      })
  );

  it.effect(
    "refuses a part past the last part of the granted size with 403",
    () =>
      Effect.gen(function* pastLastPart() {
        const handler = avatars({ maxSize: "20MiB" });

        const grant = yield* openedOf(handler, {
          name: "video.png",
          relativePath: null,
          size: 6 * 1024 * 1024,
          type: "image/png",
        });

        const sign = (partNumber: number) =>
          post(handler, {
            grant,
            operation: "uploadPart",
            partNumber,
            type: "sign",
            uploadId: "up-1",
          });

        expect((yield* sign(2)).status).toBe(200);
        expect(yield* sign(3)).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "Part 3 is past the 2 parts the upload grant covers. Upload the file in parts of 5242880 bytes.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
      })
  );

  it.effect(
    "presigns no URL that outlives its grant, and refuses the grant once its 24 hours end",
    () =>
      Effect.gen(function* expiry() {
        yield* fakeTime;

        const handler = avatars();
        const grant = yield* grantOf(handler);

        const sign = post(handler, {
          grant,
          operation: "putObject",
          type: "sign",
        });

        yield* advance(24 * 60 * 60 * 1000 - 60_000);

        const { json } = yield* sign;

        expect(
          new URL((yield* signedOf(json)).url).searchParams.get("X-Amz-Expires")
        ).toBe("60");

        yield* advance(59_000);
        expect((yield* sign).status).toBe(200);

        yield* advance(1000);
        expect(yield* sign).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "The upload grant expired. Retry the file to start the upload again.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
      }).pipe(Effect.scoped)
  );
});

describe("s3Handler open", () => {
  it.effect(
    "creates the multipart upload at S3 with the granted type, and seals its upload id into a new grant",
    () =>
      Effect.gen(function* openUpload() {
        const handler = avatars();
        const grant = yield* grantOf(handler);

        s3Replies(created);

        const { json, status } = yield* post(handler, { grant, type: "open" });

        expect(status).toBe(200);
        expect(json).toMatchObject({ uploadId: "up-1" });
        expect(s3Calls).toStrictEqual([
          "POST /avatars/user-1/me.png?uploads image/png content-type;host",
        ]);
      })
  );

  it.effect.each([
    {
      grantFor: grantOf,
      name: "a grant from start, which names no upload",
      operation: { operation: "uploadPart", partNumber: 1 } as const,
    },
    {
      grantFor: openedOf,
      name: "the grant of another upload",
      operation: { operation: "uploadPart", partNumber: 1 } as const,
    },
    {
      grantFor: openedOf,
      name: "the grant of another upload",
      operation: { operation: "completeMultipartUpload" } as const,
    },
  ])(
    "refuses to sign $operation.operation of up-2 with $name",
    ({ grantFor, operation }) =>
      Effect.gen(function* foreignUpload() {
        const handler = avatars();
        const grant = yield* grantFor(handler, photo);

        expect(
          yield* post(handler, {
            grant,
            type: "sign",
            uploadId: "up-2",
            ...operation,
          })
        ).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "The upload grant does not cover this multipart upload. Retry the file to start the upload again.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
      })
  );

  it.effect("rethrows S3's refusal to create the upload", () =>
    Effect.gen(function* createRefused() {
      const handler = avatars();
      const grant = yield* grantOf(handler);

      s3Replies(
        () =>
          new Response("<Error><Code>AccessDenied</Code></Error>", {
            status: 403,
          })
      );

      const failure = yield* thrown(handler, { grant, type: "open" });

      expect(failure).toMatchObject({
        detail:
          "sendwich s3Handler could not create the multipart upload of avatars/user-1/me.png: S3 answered 403 AccessDenied. Check the credentials passed to s3Bucket, and that they may write to the bucket.",
        message: "The file storage is not available. Try again later.",
      });
    })
  );
});

describe("s3Handler content types", () => {
  const signedType = Effect.fnUntraced(function* signedType(
    handler: (request: Request) => Promise<Response>,
    file: Claim
  ) {
    const grant = yield* grantOf(handler, file);

    const { json } = yield* post(handler, {
      grant,
      operation: "putObject",
      type: "sign",
    });

    return (yield* signedOf(json)).headers?.["content-type"];
  });

  it.effect.each([
    {
      file: { name: "me.png", relativePath: null, size: 4, type: "IMAGE/PNG" },
      handler: avatars(),
      route: "accept image/*",
      signed: "image/png",
    },
    {
      file: {
        name: "me.png",
        relativePath: null,
        size: 4,
        type: "image/png;x=,text/html",
      },
      handler: avatars(),
      route: "accept image/*",
      signed: "image/png",
    },
    {
      file: { name: "x.png", relativePath: null, size: 4, type: "text/html" },
      handler: avatars({ accept: [".png"] }),
      route: "accept .png, which takes the file by its extension",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "a.pdf",
        relativePath: null,
        size: 4,
        type: "application/pdf",
      },
      handler: unlimited(),
      route: "no accept",
      signed: "application/pdf",
    },
    {
      file: { name: "x.html", relativePath: null, size: 4, type: "text/html" },
      handler: unlimited(),
      route: "no accept",
      signed: "application/octet-stream",
    },
    {
      file: { name: "x.xml", relativePath: null, size: 4, type: "text/xml" },
      handler: unlimited(),
      route: "no accept",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "x.svg",
        relativePath: null,
        size: 4,
        type: "image/svg+xml",
      },
      handler: unlimited(),
      route: "no accept",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "x.xhtml",
        relativePath: null,
        size: 4,
        type: "application/xhtml+xml",
      },
      handler: unlimited({ accept: ["*/*"] }),
      route: "accept */*",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "logo.svg",
        relativePath: null,
        size: 4,
        type: "image/svg+xml; charset=utf-8",
      },
      handler: avatars({ accept: ["image/png", "Image/SVG+XML"] }),
      route: "accept image/svg+xml, which names the type",
      signed: "image/svg+xml",
    },
    {
      file: { name: "x.xsl", relativePath: null, size: 4, type: "text/xsl" },
      handler: unlimited(),
      route: "no accept",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "x.bin",
        relativePath: null,
        size: 4,
        type: "unknown/unknown",
      },
      handler: unlimited({ accept: ["*/*"] }),
      route: "accept */*",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "x.bin",
        relativePath: null,
        size: 4,
        type: "application/unknown",
      },
      handler: unlimited({ accept: ["application/*"] }),
      route: "accept application/*",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "x.jxl",
        relativePath: null,
        size: 4,
        type: "image/jxl",
      },
      handler: avatars(),
      route: "accept image/*",
      signed: "application/octet-stream",
    },
    {
      file: {
        name: "data.bin",
        relativePath: null,
        size: 4,
        type: "application/x-custom",
      },
      handler: unlimited({ accept: ["application/x-custom"] }),
      route: "accept application/x-custom, which names the type",
      signed: "application/x-custom",
    },
  ])(
    "signs $file.type as $signed at a route with $route",
    ({ file, handler, signed }) =>
      Effect.gen(function* signTheMediaType() {
        expect(yield* signedType(handler, file)).toBe(signed);
      })
  );

  it.effect.each([
    { name: "logo.svg", pattern: "image/*", type: "image/svg+xml" },
    { name: "page.html", pattern: "text/*", type: "text/html" },
    { name: "feed.xml", pattern: "application/*", type: "application/xml" },
    { name: "style.xsl", pattern: "text/*", type: "text/xsl" },
  ])(
    "refuses $type at a route that accepts $pattern, because a wildcard does not take a type browsers run script in",
    ({ name, pattern, type }) =>
      Effect.gen(function* refuseActive() {
        expect(
          yield* post(avatars({ accept: [pattern] }), {
            files: [{ name, relativePath: null, size: 4, type }],
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "invalid_type",
            detail: `${name} has the type "${type}", and this route accepts ${pattern}. Upload a file of an accepted type.`,
            message: "This type of file is not accepted.",
          },
          status: 400,
        });
      })
  );

  it.effect(
    "refuses a type that lists a second type, which browsers would read as the last one",
    () =>
      Effect.gen(function* refuseList() {
        expect(
          yield* post(avatars(), {
            files: [
              {
                name: "x.html",
                relativePath: null,
                size: 4,
                type: "image/a,text/html",
              },
            ],
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "invalid_type",
            detail:
              "x.html has no valid media type, and this route accepts image/*. Upload a file of an accepted type.",
            message: "This type of file is not accepted.",
          },
          status: 400,
        });
      })
  );
});

describe("s3Handler options", () => {
  it.effect(
    "reads credentials from a function on every sign, and takes an undefined sessionToken",
    () =>
      Effect.gen(function* rotatingKeys() {
        const first = {
          accessKeyId: "AKIAFIRST",
          secretAccessKey: "first-secret",
        };

        const second = {
          accessKeyId: "AKIASECOND",
          secretAccessKey: "second-secret",
          sessionToken: undefined,
        };

        let calls = 0;

        const handler = avatars({
          bucket: s3Bucket({
            ...bucketOptions,
            credentials: () => {
              calls += 1;

              return calls === 1 ? first : second;
            },
          }),
        });

        const grant = yield* grantOf(handler);

        const signedKey = post(handler, {
          grant,
          operation: "putObject",
          type: "sign",
        }).pipe(
          Effect.flatMap(({ json }) => signedOf(json)),
          Effect.map(
            ({ url }) =>
              new URL(url).searchParams.get("X-Amz-Credential")?.split("/")[0]
          )
        );

        expect([yield* signedKey, yield* signedKey]).toStrictEqual([
          "AKIAFIRST",
          "AKIASECOND",
        ]);
      })
  );

  it.effect("refuses to sign one PUT over 5 GiB, pointing at multipart", () =>
    Effect.gen(function* overPutLimit() {
      const handler = unlimited();

      const grant = yield* grantOf(handler, {
        name: "big.png",
        relativePath: null,
        size: 5 * 1024 ** 3 + 1,
        type: "image/png",
      });

      expect(
        yield* post(handler, { grant, operation: "putObject", type: "sign" })
      ).toStrictEqual({
        json: {
          code: "too_large",
          detail: `S3 takes at most ${5 * 1024 ** 3} bytes (5 GiB) in one PUT, and this file is ${5 * 1024 ** 3 + 1} bytes. Upload it in parts with the multipart option of s3Upload.`,
          message: "This file is too large to upload.",
        },
        status: 400,
      });
    })
  );

  it.each([
    {
      make: () => avatars({ name: "" }),
      message:
        'sendwich s3Handler options are not valid: it is empty. Give each route its own name, such as "avatars", so that a grant from one route never runs the onUploaded or verify of another.\n  at ["name"]',
      name: "an empty name",
    },
    {
      make: () =>
        s3Handler(
          // SAFETY: the test passes the options a JavaScript caller could leave the name out of.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges options the types reject
          { authorize: () => ({ deny: "No" }), bucket, secret } as never
        ),
      message:
        'sendwich s3Handler options are not valid: name is missing. Give each route its own name, such as "avatars", so that a grant from one route never runs the onUploaded or verify of another.\n  at ["name"]',
      name: "no name",
    },
    {
      make: () =>
        // SAFETY: the test passes the plain bucket settings a JavaScript caller could pass without s3Bucket.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges a bucket the types reject
        avatars({ bucket: bucketOptions as never }),
      message:
        "sendwich s3Handler options are not valid: bucket is not a bucket that s3Bucket made. Wrap the bucket settings in s3Bucket, as in bucket: s3Bucket({ endpoint, region, credentials }), and pass that bucket to every route that stores in it.",
      name: "plain bucket settings",
    },
  ])("throws a TypeError for $name", ({ make, message }) => {
    expect(make).toThrow(new TypeError(message));
  });

  it.effect.each([
    { name: "neither key nor deny", returned: { allow: true } },
    { name: "a key without an owner", returned: { key: () => "a" } },
    { name: "an empty owner", returned: { key: () => "a", owner: "" } },
  ])("throws a TypeError when authorize returns $name", ({ returned }) =>
    Effect.gen(function* badAuthorization() {
      const handler = avatars({
        // SAFETY: the test sends the shape a JavaScript caller could return.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an invalid authorize answer
        authorize: () => returned as never,
      });

      expect(
        yield* thrown(handler, { files: [photo], type: "start" })
      ).toStrictEqual(
        new TypeError(
          "sendwich s3Handler: authorize must return { owner, key }, with the id of the user who uploads as owner and a function that names each file's object as key, or { deny } with the message to show."
        )
      );
    })
  );
});

const stored =
  (headers: Readonly<Record<string, string>>, status = 200) =>
  () =>
    new Response(null, { headers, status });

const pngEtag = '"5d41402abc4b2a76b9719d911017c592"';

const pngObject = stored({
  "content-length": "10",
  "content-type": "image/png",
  etag: pngEtag,
});

const verified = <Upload>(
  handler: {
    readonly verify: (
      token: string,
      check: { readonly owner: string }
    ) => Promise<Upload>;
  },
  token: string,
  owner = "user-1"
) => settled(() => handler.verify(token, { owner }));

const invalidToken = new UploadRefusedError(
  "forbidden",
  "The upload token is not valid for this route. Send the token s3Upload answered for a file uploaded through this route."
);

describe("s3Handler verify", () => {
  it.effect(
    "answers the granted key, the file name the browser sent, the size and type, and the ETag S3 answered, once S3 holds that object",
    () =>
      Effect.gen(function* verifyUpload() {
        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(pngObject);

        expect(yield* verified(handler, token)).toStrictEqual({
          etag: pngEtag,
          key: "avatars/user-1/me.png",
          meta: undefined,
          name: "me.png",
          size: 10,
          type: "image/png",
        });
      })
  );

  it.effect.each([
    { name: "an empty string", token: "" },
    { name: "no string", token: undefined },
  ])("refuses $name as a missing token", ({ token }) =>
    Effect.gen(function* missing() {
      expect(
        // SAFETY: the test sends what a request body without a token parses to.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the token comes from an untyped request body
        yield* verified(avatars(), token as never)
      ).toStrictEqual(
        new UploadRefusedError(
          "forbidden",
          "The upload token is missing. Send the token from the result of s3Upload to save the upload."
        )
      );
    })
  );

  it.effect("refuses a token for another owner as forbidden", () =>
    Effect.gen(function* otherOwner() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      s3Replies(pngObject);

      expect(yield* verified(handler, token, "user-2")).toStrictEqual(
        new UploadRefusedError(
          "forbidden",
          "The upload belongs to another user. Upload the file again as the user who saves it."
        )
      );
      expect(s3Calls).toStrictEqual([]);
    })
  );

  it.effect(
    "refuses a token 24 hours after the upload started as expired",
    () =>
      Effect.gen(function* expiredToken() {
        yield* fakeTime;

        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(pngObject);
        yield* advance(24 * 60 * 60 * 1000);

        expect(yield* verified(handler, token)).toStrictEqual(
          new UploadRefusedError(
            "expired",
            "The upload token expired 24 hours after the upload started. Upload the file again."
          )
        );
      }).pipe(Effect.scoped)
  );

  it.effect("answers not_found while S3 holds no object at the key", () =>
    Effect.gen(function* unfinished() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      s3Replies(stored({}, 404));

      expect(yield* verified(handler, token)).toStrictEqual(
        new UploadRefusedError(
          "not_found",
          "S3 has no object at avatars/user-1/me.png, so the upload has not finished. Save the upload once the file is complete, or upload it again."
        )
      );
    })
  );

  it.effect.each([
    {
      headers: {
        "content-length": "11",
        "content-type": "image/png",
        etag: pngEtag,
      },
      held: "11 bytes of image/png",
    },
    {
      headers: {
        "content-length": "10",
        "content-type": "image/jpeg",
        etag: pngEtag,
      },
      held: "10 bytes of image/jpeg",
    },
  ])("answers conflict when S3 holds $held at the key", ({ headers, held }) =>
    Effect.gen(function* replaced() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      s3Replies(stored(headers));

      expect(yield* verified(handler, token)).toStrictEqual(
        new UploadRefusedError(
          "conflict",
          `The object at avatars/user-1/me.png holds ${held}, and the upload was granted 10 bytes of image/png, so another upload replaced it. Upload the file again.`
        )
      );
    })
  );

  it.effect(
    "rejects with an Error whose detail names the permissions when S3 answers 403",
    () =>
      Effect.gen(function* denied() {
        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(stored({}, 403));

        expect(yield* verified(handler, token)).toMatchObject({
          detail:
            "sendwich s3Handler could not check the object at avatars/user-1/me.png: S3 answered 403. Check the credentials passed to s3Bucket, and that they may read the bucket with s3:GetObject, plus s3:ListBucket so that a missing object answers 404 rather than 403.",
          message: "The file storage is not available. Try again later.",
        });
      })
  );

  it.effect(
    "rejects with an Error whose detail names the missing ETag when S3 answers 200 without one",
    () =>
      Effect.gen(function* noEtag() {
        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(
          stored({ "content-length": "10", "content-type": "image/png" })
        );

        expect(yield* verified(handler, token)).toMatchObject({
          detail:
            "sendwich s3Handler could not check the object at avatars/user-1/me.png: S3 answered 200 with no ETag. Check the endpoint passed to s3Bucket, and that a proxy in front of the bucket passes the ETag header through.",
          message: "The file storage is not available. Try again later.",
        });
      })
  );

  it.effect("throws a TypeError when the owner to check is empty", () =>
    Effect.gen(function* emptyOwner() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      expect(yield* verified(handler, token, "")).toStrictEqual(
        new TypeError(
          "sendwich s3Handler: verify needs { owner }, a non-empty string that names the user who saves the upload, as authorize returned it."
        )
      );
    })
  );
});

const invalidGrant = {
  json: {
    code: "forbidden",
    detail:
      "The upload grant is not valid for this route. Retry the file to start the upload again.",
    message: "The upload was not allowed. Try again.",
  },
  status: 403,
};

const claimsJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json)
);

const forged = (grant: string) => {
  const [payload = "", signature = ""] = grant.split(".");

  const claims = Schema.decodeUnknownSync(claimsJson)(
    Buffer.from(payload, "base64url").toString()
  );

  const edited = Schema.encodeSync(claimsJson)({
    ...claims,
    key: "avatars/user-2/me.png",
  });

  return `${Buffer.from(edited).toString("base64url")}.${signature}`;
};

const avatarsScope = JSON.stringify([
  "avatars",
  `${bucketOptions.endpoint}/`,
  ["image/*"],
  1_000_000,
]);

const sealedAs = Effect.fnUntraced(function* sealedAs(
  claims: Readonly<Record<string, Schema.Json>>
) {
  const payload = Buffer.from(
    yield* Schema.encodeEffect(claimsJson)(claims).pipe(Effect.orDie)
  ).toString("base64url");

  const key = yield* Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { hash: "SHA-256", name: "HMAC" },
      false,
      ["sign"]
    )
  );

  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`sendwich-grant-v1\n${avatarsScope}\n${payload}`)
    )
  );

  return `${payload}.${Buffer.from(signature).toString("base64url")}`;
});

describe("s3Handler grants", () => {
  const accept = ["image/webp", "image/png"];

  it.effect(
    "refuses a grant sealed before grants carried the file name, so the file uploads again",
    () =>
      Effect.gen(function* unnamedGrant() {
        const handler = avatars();
        const grant = yield* grantOf(handler);

        const claims = yield* Schema.decodeUnknownEffect(claimsJson)(
          Buffer.from(grant.split(".")[0] ?? "", "base64url").toString()
        ).pipe(Effect.orDie);

        const { name: _name, ...unnamedClaims } = claims;
        const resealed = yield* sealedAs(claims);
        const unnamed = yield* sealedAs(unnamedClaims);

        expect([
          resealed === grant,
          yield* post(handler, {
            grant: unnamed,
            operation: "putObject",
            type: "sign",
          }),
        ]).toStrictEqual([true, invalidGrant]);
      })
  );

  it.effect.each([
    {
      name: "another secret",
      overrides: { secret: "another secret that is at least 32 bytes" },
    },
    {
      name: "another bucket",
      overrides: {
        bucket: s3Bucket({
          ...bucketOptions,
          endpoint: "https://other.s3.amazonaws.com",
        }),
      },
    },
    { name: "another accept list", overrides: { accept: ["image/png"] } },
    { name: "another maxSize", overrides: { maxSize: "2MB" as const } },
    { name: "the same rules and another name", overrides: { name: "logos" } },
  ])("refuses to sign with a grant from a route with $name", ({ overrides }) =>
    Effect.gen(function* foreignGrant() {
      const grant = yield* grantOf(avatars({ accept }));

      expect(
        yield* post(avatars({ accept, ...overrides }), {
          grant,
          operation: "putObject",
          type: "sign",
        })
      ).toStrictEqual(invalidGrant);
    })
  );

  it.effect.each([
    { name: "another maxFiles", overrides: { maxFiles: 1 } },
    {
      name: "the same accept in another order",
      overrides: { accept: ["image/png", "image/webp"] },
    },
  ])("signs with a grant from a route with $name", ({ overrides }) =>
    Effect.gen(function* sameScope() {
      const grant = yield* grantOf(avatars({ accept }));

      expect(
        (yield* post(avatars({ accept, ...overrides }), {
          grant,
          operation: "putObject",
          type: "sign",
        })).status
      ).toBe(200);
    })
  );

  it.effect.each([
    { entry: "open", refusal: invalidGrant, tamper: forged },
    { entry: "sign", refusal: invalidGrant, tamper: forged },
    { entry: "sign", refusal: invalidGrant, tamper: () => "not-a-grant" },
    { entry: "complete", refusal: invalidGrant, tamper: forged },
    { entry: "verify", refusal: invalidToken, tamper: forged },
  ] as const)(
    "$entry refuses an edited grant without asking S3 or running onUploaded",
    ({ entry, refusal, tamper }) =>
      Effect.gen(function* tampered() {
        const onUploaded = vi.fn(() => ({ saved: true }));
        const handler = avatars({ onUploaded });
        const grant = tamper(yield* grantOf(handler));

        s3Replies(pngObject);

        const refused =
          entry === "verify"
            ? yield* verified(handler, grant)
            : yield* post(
                handler,
                entry === "sign"
                  ? { grant, operation: "putObject", type: "sign" }
                  : { grant, type: entry }
              );

        expect([refused, s3Calls, onUploaded.mock.calls]).toStrictEqual([
          refusal,
          [],
          [],
        ]);
      })
  );
});

interface Locals {
  readonly user: string;
}

const confirming = (
  onUploaded: NonNullable<
    S3HandlerOptions<undefined, Locals, unknown>["onUploaded"]
  >
) =>
  s3Handler({
    accept: ["image/*"],
    authorize: (_batch, locals: Locals) => ({
      key: (file) => `avatars/${locals.user}/${file.name}`,
      owner: locals.user,
    }),
    bucket,
    maxSize: "1MB",
    name: "avatars",
    onUploaded,
    secret,
  });

const startedAt = Effect.fnUntraced(function* startedAt(
  handler: ReturnType<typeof confirming>
) {
  const response = yield* Effect.promise(() =>
    handler(requestOf({ files: [photo], type: "start" }), { user: "user-1" })
  );

  const { json } = yield* answer(response);

  const { files } = yield* Effect.fromOption(startResponse(json)).pipe(
    Effect.orDie
  );

  return files[0]?.grant ?? "";
});

const completedAt = (
  handler: ReturnType<typeof confirming>,
  grant: string,
  request = requestOf({ grant, type: "complete" })
) =>
  Effect.promise(() => handler(request, { user: "user-2" })).pipe(
    Effect.flatMap(answer)
  );

const databaseDown = new Error("the database is down");

const throwing = () => {
  throw databaseDown;
};

describe("s3Handler complete", () => {
  it.effect(
    "runs onUploaded with the stored object, the grant's owner, the request and the route's context, and answers its data",
    () =>
      Effect.gen(function* confirm() {
        const handler = confirming(({ object, owner, request }, locals) => ({
          etag: object.etag,
          key: object.key,
          name: object.name,
          owner,
          requestId: request.headers.get("x-request-id"),
          size: object.size,
          type: object.type,
          user: locals.user,
        }));

        const grant = yield* startedAt(handler);

        const sent = new Request(requestOf({ grant, type: "complete" }), {
          headers: { "x-request-id": "complete-1" },
        });

        s3Replies(pngObject);

        expect(yield* completedAt(handler, grant, sent)).toStrictEqual({
          json: {
            data: {
              etag: pngEtag,
              key: "avatars/user-1/me.png",
              name: "me.png",
              owner: "user-1",
              requestId: "complete-1",
              size: 10,
              type: "image/png",
              user: "user-2",
            },
          },
          status: 200,
        });
      })
  );

  it.effect.each([
    {
      detail:
        "S3 holds no object at avatars/user-1/me.png to match the upload, so the file uploads again.",
      name: "no object",
      reply: stored({}, 404),
    },
    {
      detail:
        "The object S3 holds at avatars/user-1/me.png does not match the upload, so the file uploads again.",
      name: "an object of another size",
      reply: stored({
        "content-length": "11",
        "content-type": "image/png",
        etag: pngEtag,
      }),
    },
  ])(
    "answers 409 not_stored when S3 holds $name at the key, without running onUploaded",
    ({ detail, reply }) =>
      Effect.gen(function* notStored() {
        const onUploaded = vi.fn(() => ({ saved: true }));
        const handler = confirming(onUploaded);
        const grant = yield* startedAt(handler);

        s3Replies(reply);

        expect(yield* completedAt(handler, grant)).toStrictEqual({
          json: {
            code: "not_stored",
            detail,
            message: "The upload did not finish. Try again.",
          },
          status: 409,
        });
        expect(onUploaded.mock.calls).toStrictEqual([]);
      })
  );

  it.effect.each([
    {
      hook: "authorize",
      overrides: { authorize: throwing },
      sent: (_handler: ReturnType<typeof avatars>) =>
        Effect.succeed<Body>({ files: [photo], type: "start" }),
    },
    {
      hook: "onUploaded",
      overrides: { onUploaded: throwing },
      sent: (handler: ReturnType<typeof avatars>) =>
        grantOf(handler).pipe(
          Effect.map((grant): Body => ({ grant, type: "complete" }))
        ),
    },
  ])(
    "rethrows what $hook throws, so the framework logs it and answers 500",
    ({ overrides, sent }) =>
      Effect.gen(function* rethrow() {
        const handler = avatars(overrides);
        const body = yield* sent(handler);

        s3Replies(pngObject);

        expect(yield* thrown(handler, body)).toBe(databaseDown);
      })
  );

  it.effect(
    "answers 400 bad_input to a complete message at a route without onUploaded, without asking S3",
    () =>
      Effect.gen(function* noHook() {
        const handler = avatars();
        const grant = yield* grantOf(handler);

        s3Replies(pngObject);

        expect(yield* post(handler, { grant, type: "complete" })).toStrictEqual(
          {
            json: {
              code: "bad_input",
              detail:
                "This route has no onUploaded, so it confirms no upload. Pass onUploaded to s3Handler to record each finished upload, or point the endpoint option of s3Upload at the route that has it.",
              message: "The upload was refused. Check the file and try again.",
            },
            status: 400,
          }
        );
        expect(s3Calls).toStrictEqual([]);
      })
  );
});

const readUrl = (key: string, reading?: ReadOptions) =>
  Effect.promise(() => bucket.url(key, reading)).pipe(
    Effect.map((url) => {
      const signed = new URL(url);

      return {
        disposition: signed.searchParams.get("response-content-disposition"),
        expires: signed.searchParams.get("X-Amz-Expires"),
        object: `${signed.origin}${signed.pathname}`,
        signedHeaders: signed.searchParams.get("X-Amz-SignedHeaders"),
      };
    })
  );

const unreadable = (key: string, reading?: ReadOptions) =>
  settled(() => bucket.url(key, reading));

const keysOf = (json: Schema.Json) =>
  Effect.fromOption(startResponse(json)).pipe(
    Effect.map(({ files }) => files.map(({ key }) => key)),
    Effect.orDie
  );

const rated = Schema.toStandardSchemaV1(
  Schema.Struct({ rating: Schema.NumberFromString })
);

const ratedRoute = (
  overrides: Partial<
    S3HandlerOptions<
      undefined,
      undefined,
      unknown,
      undefined,
      { readonly rating: number },
      { readonly rating: string }
    >
  > = {}
) =>
  s3Handler({
    authorize: () => ({
      key: (file) => `rated/${file.meta.rating}/${file.name}`,
      owner: "user-1",
    }),
    bucket,
    meta: rated,
    name: "rated",
    secret,
    ...overrides,
  });

describe("s3Handler file paths and meta", () => {
  it.effect(
    "passes each file's relativePath to the key function, so a key keeps the folder",
    () =>
      Effect.gen(function* keepFolders() {
        const handler = avatars({
          authorize: () => ({
            key: (file) =>
              `avatars/user-1/${file.relativePath ?? `loose/${file.name}`}`,
            owner: "user-1",
          }),
        });

        const { json } = yield* post(handler, {
          files: [inFolder("trip/day-1/me.png"), inFolder(null)],
          type: "start",
        });

        expect(yield* keysOf(json)).toStrictEqual([
          "avatars/user-1/trip/day-1/me.png",
          "avatars/user-1/loose/me.png",
        ]);
      })
  );

  it.effect(
    "answers the file's own name from verify for a file dropped in a folder, not its relativePath",
    () =>
      Effect.gen(function* nameInFolder() {
        const handler = avatars();
        const token = yield* grantOf(handler, inFolder("trip/day-1/me.png"));

        s3Replies(pngObject);

        expect(yield* verified(handler, token)).toMatchObject({
          key: "avatars/user-1/me.png",
          name: "me.png",
        });
      })
  );

  it.effect(
    "takes a relativePath of 1024 characters, counting a character outside the Basic Multilingual Plane as one",
    () =>
      Effect.gen(function* longPath() {
        const relativePath = `${"📷".repeat(1018)}/a.png`;

        const { json } = yield* post(unlimited(), {
          files: [inFolder(relativePath)],
          type: "start",
        });

        expect(yield* keysOf(json)).toStrictEqual(["files/me.png"]);
      })
  );

  it.effect(
    "refuses a batch whose key function names one key twice with 400, naming both files and the key, without granting either",
    () =>
      Effect.gen(function* duplicateKeys() {
        const handler = avatars({
          authorize: () => ({
            key: (file) => `avatars/user-1/${file.name}`,
            owner: "user-1",
          }),
        });

        expect(
          yield* post(handler, {
            files: [inFolder("trip/me.png"), inFolder("home/me.png")],
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "bad_input",
            detail:
              'trip/me.png and home/me.png would both upload to the key "avatars/user-1/me.png", so one would overwrite the other. Return a key from authorize that includes the file\'s relativePath or a random id, so each file in a batch gets its own key.',
            message: refusedMessage,
          },
          status: 400,
        });
      })
  );

  it.effect(
    "parses each file's meta with the meta schema before the key function sees it",
    () =>
      Effect.gen(function* parseMeta() {
        const handler = ratedRoute({
          authorize: () => ({
            key: (file) => `rated/${file.meta.rating + 1}/${file.name}`,
            owner: "user-1",
          }),
        });

        const { json } = yield* post(handler, {
          files: [{ ...photo, meta: { rating: "4" } }],
          type: "start",
        });

        expect(yield* keysOf(json)).toStrictEqual(["rated/5/me.png"]);
      })
  );

  it.effect.each([
    {
      detail:
        "The meta of trip/me.png is not valid: rating: Expected string. Set meta that matches the meta schema of this route.",
      issues: [{ message: "Expected string", path: ["rating"] }],
      meta: { rating: 4 },
      name: "meta the schema refuses",
    },
    {
      detail:
        "The meta of trip/me.png is not valid: Expected object. Set meta that matches the meta schema of this route.",
      issues: [{ message: "Expected object", path: [] }],
      meta: undefined,
      name: "no meta at a route whose schema needs it",
    },
    {
      detail:
        "The meta of trip/me.png is 5013 bytes of JSON, and this route takes at most 4096. Keep large values out of meta, and send an id the backend can look up instead.",
      issues: [
        {
          message:
            "The details for this file are 5013 bytes, over the limit of 4096 bytes.",
          path: [],
        },
      ],
      meta: { rating: "4".repeat(5000) },
      name: "meta over 4096 bytes of JSON",
    },
  ])(
    "refuses $name with 400 before authorize runs, naming the file in each issue",
    ({ detail, issues, meta }) =>
      Effect.gen(function* badMeta() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        expect(
          yield* post(ratedRoute({ authorize }), {
            files: [
              {
                ...inFolder("trip/me.png"),
                ...(meta !== undefined && { meta }),
              },
            ],
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "bad_input",
            detail,
            issues: issues.map((issue) => ({ file: "me.png", ...issue })),
            message: "Some details for this upload are missing or not valid.",
          },
          status: 400,
        });
        expect(authorize).not.toHaveBeenCalled();
      })
  );

  it.effect(
    "names every file whose meta the schema refuses in one refusal, in batch order",
    () =>
      Effect.gen(function* everyBadMeta() {
        expect(
          yield* post(
            ratedRoute({
              authorize: () => ({ key: () => "never", owner: "user-1" }),
            }),
            {
              files: [
                { ...inFolder(null, "one.png"), meta: { rating: 1 } },
                { ...inFolder(null, "good.png"), meta: { rating: "4" } },
                { ...inFolder(null, "two.png"), meta: { rating: 2 } },
              ],
              type: "start",
            }
          )
        ).toStrictEqual({
          json: {
            code: "bad_input",
            detail:
              "The meta of one.png is not valid: rating: Expected string. Set meta that matches the meta schema of this route. The meta of two.png is not valid: rating: Expected string. Set meta that matches the meta schema of this route.",
            issues: [
              { file: "one.png", message: "Expected string", path: ["rating"] },
              { file: "two.png", message: "Expected string", path: ["rating"] },
            ],
            message: "Some details for this upload are missing or not valid.",
          },
          status: 400,
        });
      })
  );

  it.effect(
    "ends each issue in the detail with one period when the schema's message has its own",
    () =>
      Effect.gen(function* periodOnce() {
        const handler = s3Handler({
          authorize: () => ({ key: () => "never", owner: "user-1" }),
          bucket,
          meta: {
            "~standard": {
              validate: () => ({
                issues: [{ message: "Add a caption.", path: ["caption"] }],
              }),
              vendor: "test",
              version: 1,
            },
          },
          name: "captioned",
          secret,
        });

        const { json } = yield* post(handler, {
          files: [{ ...photo, meta: {} }],
          type: "start",
        });

        expect(json).toMatchObject({
          detail:
            "The meta of me.png is not valid: caption: Add a caption. Set meta that matches the meta schema of this route.",
        });
      })
  );

  it.effect(
    "drops the meta the browser sends to a route without a meta schema, however large",
    () =>
      Effect.gen(function* dropMeta() {
        const handler = s3Handler({
          authorize: () => ({
            key: (file) =>
              `avatars/${file.meta === undefined ? "no-meta" : "meta"}/me.png`,
            owner: "user-1",
          }),
          bucket,
          name: "avatars",
          onUploaded: ({ meta }) => ({ dropped: meta === undefined }),
          secret,
        });

        const { json, status } = yield* post(handler, {
          files: [{ ...photo, meta: { rating: "4".repeat(5000) } }],
          type: "start",
        });

        const [grant] = (yield* Effect.fromOption(startResponse(json)).pipe(
          Effect.orDie
        )).files.map((file) => file.grant);

        s3Replies(pngObject);

        expect([
          status,
          yield* keysOf(json),
          yield* post(handler, { grant: grant ?? "", type: "complete" }),
        ]).toStrictEqual([
          200,
          ["avatars/no-meta/me.png"],
          { json: { data: { dropped: true } }, status: 200 },
        ]);
      })
  );

  it.effect(
    "runs onUploaded with the meta the grant carried, parsed by the meta schema",
    () =>
      Effect.gen(function* metaInGrant() {
        const handler = ratedRoute({
          onUploaded: ({ meta, object }) => ({ key: object.key, meta }),
        });

        const grant = yield* grantOf(handler, {
          ...photo,
          meta: { rating: "4" },
        });

        s3Replies(pngObject);

        expect(yield* post(handler, { grant, type: "complete" })).toStrictEqual(
          {
            json: { data: { key: "rated/4/me.png", meta: { rating: 4 } } },
            status: 200,
          }
        );
      })
  );

  it.effect(
    "completes a file whose meta schema coerces the meta it validates in place, as ajv with coerceTypes does",
    () =>
      Effect.gen(function* coercedInPlace() {
        const coercing: StandardSchemaV1<
          { rating: string },
          { readonly rating: number }
        > = {
          "~standard": {
            validate: (value) => {
              if (
                Predicate.hasProperty(value, "rating") &&
                Predicate.isString(value.rating)
              ) {
                const rating = Number(value.rating);

                Object.assign(value, { rating });

                return { value: { rating } };
              }

              return { issues: [{ message: "Expected a string rating" }] };
            },
            vendor: "coercing",
            version: 1,
          },
        };

        const onUploaded = vi.fn(
          (_uploaded: Uploaded<{ readonly rating: number }>) => ({
            saved: true,
          })
        );

        const handler = s3Handler({
          authorize: () => ({ key: () => "rated/me.png", owner: "user-1" }),
          bucket,
          meta: coercing,
          name: "rated",
          onUploaded,
          secret,
        });

        const grant = yield* grantOf(handler, {
          ...photo,
          meta: { rating: "4" },
        });

        s3Replies(pngObject);

        expect(yield* post(handler, { grant, type: "complete" })).toStrictEqual(
          { json: { data: { saved: true } }, status: 200 }
        );
        expect(onUploaded.mock.calls.map(([{ meta }]) => meta)).toStrictEqual([
          { rating: 4 },
        ]);
      })
  );

  it.effect(
    "refuses complete as forbidden, without asking S3 or running onUploaded, when the grant's meta no longer matches the route's meta schema",
    () =>
      Effect.gen(function* changedSchema() {
        const grant = yield* grantOf(ratedRoute(), {
          ...photo,
          meta: { rating: "4" },
        });

        const onUploaded = vi.fn(() => ({ saved: true }));

        const redeployed = s3Handler({
          authorize: () => ({ key: () => "never", owner: "user-1" }),
          bucket,
          meta: Schema.toStandardSchemaV1(
            Schema.Struct({ stars: Schema.NumberFromString })
          ),
          name: "rated",
          onUploaded,
          secret,
        });

        s3Replies(pngObject);

        expect(
          yield* post(redeployed, { grant, type: "complete" })
        ).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "The meta in the upload grant no longer matches the meta schema of this route. Retry the file to start the upload again.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
        expect([s3Calls, onUploaded.mock.calls]).toStrictEqual([[], []]);
      })
  );

  it.effect(
    "answers the meta the token sealed from verify, parsed by the meta schema as onUploaded gets it",
    () =>
      Effect.gen(function* verifyMeta() {
        const handler = ratedRoute();

        const grant = yield* grantOf(handler, {
          ...photo,
          meta: { rating: "4" },
        });

        s3Replies(pngObject);

        expect(yield* verified(handler, grant)).toStrictEqual({
          etag: pngEtag,
          key: "rated/4/me.png",
          meta: { rating: 4 },
          name: "me.png",
          size: 10,
          type: "image/png",
        });
      })
  );

  it.effect(
    "refuses verify as forbidden, without asking S3, when the token's meta no longer matches the route's meta schema",
    () =>
      Effect.gen(function* changedSchemaVerify() {
        const grant = yield* grantOf(ratedRoute(), {
          ...photo,
          meta: { rating: "4" },
        });

        const redeployed = s3Handler({
          authorize: () => ({ key: () => "never", owner: "user-1" }),
          bucket,
          meta: Schema.toStandardSchemaV1(
            Schema.Struct({ stars: Schema.NumberFromString })
          ),
          name: "rated",
          secret,
        });

        s3Replies(pngObject);

        expect(yield* verified(redeployed, grant)).toStrictEqual(
          new UploadRefusedError(
            "forbidden",
            "The meta in the upload token no longer matches the meta schema of this route. Upload the file again."
          )
        );
        expect(s3Calls).toStrictEqual([]);
      })
  );
});

describe("s3Bucket url", () => {
  it.effect.each([
    { expires: "3600", reading: undefined, set: "no options" },
    {
      expires: "3600",
      reading: { expiresIn: undefined },
      set: "an undefined expiresIn",
    },
    { expires: "604800", reading: { expiresIn: 604_800 }, set: "a week" },
  ])(
    "presigns a GET of the key in the bucket for $expires seconds with $set, and sends no request",
    ({ expires, reading }) =>
      Effect.gen(function* signedRead() {
        s3Replies(pngObject);

        expect(yield* readUrl("avatars/user-1/me.png", reading)).toStrictEqual({
          disposition: null,
          expires,
          object: `${bucketOptions.endpoint}/avatars/user-1/me.png`,
          signedHeaders: "host",
        });
        expect(s3Calls).toStrictEqual([]);
      })
  );

  it.effect.each([0, 1.5, 604_801])(
    "throws a TypeError for an expiresIn of %s",
    (expiresIn) =>
      Effect.gen(function* badLifetime() {
        expect(yield* unreadable("a.png", { expiresIn })).toStrictEqual(
          new TypeError(
            `sendwich s3Bucket: url options are not valid: expiresIn is ${expiresIn}, and url takes a whole number of seconds from 1 to 604800 (7 days), such as 3600 for an hour.\n  at ["expiresIn"]`
          )
        );
      })
  );

  it.effect.each([
    {
      disposition: `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`,
      download: "report.pdf",
      name: "a plain name",
    },
    {
      disposition: `attachment; filename="r_sum_ _final_ 100_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22%20100%25.pdf`,
      download: 'résumé "final" 100%.pdf',
      name: "accents, quotes and a percent sign",
    },
    {
      disposition: `attachment; filename="_.txt"; filename*=UTF-8''%F0%9F%93%84.txt`,
      download: "📄.txt",
      name: "an emoji",
    },
    {
      disposition: `attachment; filename=".._etc_passwd__X: y"; filename*=UTF-8''.._etc_passwd__X%3A%20y`,
      download: "../etc\\passwd\r\nX: y",
      name: "path separators and a line break",
    },
    {
      disposition: `attachment; filename="it's (1)*.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`,
      download: "it's (1)*.txt",
      name: "the characters RFC 5987 escapes",
    },
  ])(
    "signs a Content-Disposition that saves the file under download for $name",
    ({ disposition, download }) =>
      Effect.gen(function* namedDownload() {
        expect(
          yield* readUrl("avatars/user-1/me.png", { download })
        ).toStrictEqual({
          disposition,
          expires: "3600",
          object: `${bucketOptions.endpoint}/avatars/user-1/me.png`,
          signedHeaders: "host",
        });
      })
  );

  it.effect.each([
    {
      download: "",
      message:
        'download is "", and url takes the file name the browser saves the file under, as non-empty, well-formed Unicode text such as "report.pdf".\n  at ["download"]',
      name: "an empty name",
    },
    {
      download: "\uD800.pdf",
      message:
        'download is "\\ud800.pdf", and url takes the file name the browser saves the file under, as non-empty, well-formed Unicode text such as "report.pdf".\n  at ["download"]',
      name: "a name with a lone surrogate",
    },
  ])("throws a TypeError for a download of $name", ({ download, message }) =>
    Effect.gen(function* badDownload() {
      expect(yield* unreadable("a.png", { download })).toStrictEqual(
        new TypeError(
          `sendwich s3Bucket: url options are not valid: ${message}`
        )
      );
    })
  );

  it.effect("throws a TypeError for a key with a .. segment", () =>
    Effect.gen(function* badKey() {
      expect(yield* unreadable("avatars/../secrets")).toStrictEqual(
        new TypeError(
          'sendwich s3Bucket: url got the key "avatars/../secrets". Pass a non-empty object key of well-formed Unicode without . or .. segments, such as the key verify answered.'
        )
      );
    })
  );
});

describe("s3Bucket", () => {
  it.each([
    {
      message:
        'sendwich s3Bucket options are not valid: Expected a valid URL string\n  at ["endpoint"]',
      name: "an endpoint that is not a URL",
      options: { ...bucketOptions, endpoint: "photos" },
    },
    {
      message:
        'sendwich s3Bucket options are not valid: Expected a value with a length of at least 1\n  at ["region"]',
      name: "an empty region",
      options: { ...bucketOptions, region: "" },
    },
  ])("throws a TypeError for $name", ({ message, options }) => {
    expect(() => s3Bucket(options)).toThrow(new TypeError(message));
  });

  it("shows only its methods, so logging the bucket prints no credential", () => {
    expect([Reflect.ownKeys(bucket), JSON.stringify(bucket)]).toStrictEqual([
      ["remove", "url"],
      "{}",
    ]);
  });

  it.effect(
    "throws a TypeError when the credentials function returns keys that are not valid",
    () =>
      Effect.gen(function* badKeys() {
        const keyless = s3Bucket({
          ...bucketOptions,
          credentials: () => ({ accessKeyId: "", secretAccessKey: "s" }),
        });

        expect(yield* settled(() => keyless.url("a.png"))).toStrictEqual(
          new TypeError(
            'sendwich s3Bucket: credentials returned keys that are not valid: Expected a value with a length of at least 1\n  at ["accessKeyId"]. Return { accessKeyId, secretAccessKey, sessionToken? } with non-empty strings.'
          )
        );
      })
  );
});

const removing = (reply: (url: URL) => Promise<Response> | Response) => {
  const seen: string[] = [];

  vi.stubGlobal("fetch", (input: URL, init: RequestInit) => {
    const url = new URL(input);

    seen.push(
      `${init.method ?? "GET"} ${url.pathname} ${url.searchParams.get("X-Amz-SignedHeaders") ?? ""}`
    );

    return Promise.resolve(reply(url));
  });

  return seen;
};

const noContent = () => new Response(null, { status: 204 });

const removal = (keys: string | readonly string[]) =>
  settled(() => bucket.remove(keys));

describe("s3Bucket remove", () => {
  it.effect.each([
    {
      keys: "avatars/user-1/me.png",
      sent: ["DELETE /avatars/user-1/me.png host"],
      set: "one key",
    },
    {
      keys: ["avatars/user-1/a.png", "avatars/user-1/b.png"],
      sent: [
        "DELETE /avatars/user-1/a.png host",
        "DELETE /avatars/user-1/b.png host",
      ],
      set: "an array of keys",
    },
    { keys: [], sent: [], set: "an empty array" },
  ])(
    "sends one presigned DELETE per key for $set, and resolves once S3 answers",
    ({ keys, sent }) =>
      Effect.gen(function* removeKeys() {
        const seen = removing(noContent);

        expect([yield* removal(keys), seen.toSorted()]).toStrictEqual([
          undefined,
          sent,
        ]);
      })
  );

  it.effect(
    "deletes at most 8 objects at once, and resolves once every key is deleted",
    () =>
      Effect.gen(function* boundedRemoval() {
        const held = gate<Response>();
        const seen = removing(() => held.promise);
        const keys = Array.from({ length: 20 }, (_, index) => `many/${index}`);
        const removed = yield* Effect.forkChild(removal(keys));

        yield* quiet;

        const sentWhileHeld = seen.length;

        held.open(noContent());

        expect([
          sentWhileHeld,
          yield* Fiber.join(removed),
          seen.length,
        ]).toStrictEqual([8, undefined, 20]);
      })
  );

  it.effect.each([
    { bad: "avatars/../secrets", name: "a key with a .. segment" },
    { bad: "", name: "an empty key" },
  ])(
    "throws a TypeError for $name and sends no DELETE, not even for the valid keys",
    ({ bad }) =>
      Effect.gen(function* badKey() {
        const seen = removing(noContent);

        expect([
          yield* removal(["avatars/user-1/me.png", bad]),
          seen,
        ]).toStrictEqual([
          new TypeError(
            `sendwich s3Bucket: remove got the key ${JSON.stringify(bad)}. Pass a non-empty object key of well-formed Unicode without . or .. segments, or an array of them, such as the keys verify answered.`
          ),
          [],
        ]);
      })
  );

  it.effect(
    "tries every key when S3 refuses some, then rejects with an Error whose detail names the keys it did not remove",
    () =>
      Effect.gen(function* partlyRefused() {
        const seen = removing((url) => {
          if (url.pathname === "/a.png") {
            return new Response("<Error><Code>AccessDenied</Code></Error>", {
              status: 403,
            });
          }

          return url.pathname === "/c.png"
            ? Promise.reject(new TypeError("fetch failed"))
            : noContent();
        });

        const failure = yield* removal(["a.png", "b.png", "c.png"]);

        expect([seen.toSorted(), failure]).toMatchObject([
          ["DELETE /a.png host", "DELETE /b.png host", "DELETE /c.png host"],
          {
            detail: `sendwich s3Bucket could not remove 2 of 3 objects: a.png (S3 answered 403 AccessDenied), c.png (S3 at ${bucketOptions.endpoint} could not be reached). Check the endpoint and credentials passed to s3Bucket, and that the credentials may delete objects with s3:DeleteObject. Removing the same keys again is safe, because a key S3 no longer holds counts as removed.`,
            message: "The file storage is not available. Try again later.",
          },
        ]);
      })
  );
});
