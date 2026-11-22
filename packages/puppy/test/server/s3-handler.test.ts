import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type {
  ClaimedFile,
  S3HandlerOptions,
  StandardSchemaV1,
  UploadBatch,
  Uploaded,
} from "puppy/server";
import { s3Handler, UploadRefusedError } from "puppy/server";
import { afterEach, vi } from "vitest";

import type {
  EndpointRequest,
  StartRequest,
} from "../../src/protocol/endpoint.js";
import {
  openResponse,
  signResponse,
  startResponse,
} from "../../src/protocol/endpoint.js";
import { advance, fakeTime } from "../client/fixtures.js";

type Claim = StartRequest["files"][number];

const bucket = {
  credentials: {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  },
  endpoint: "https://photos.s3.us-east-1.amazonaws.com",
  region: "us-east-1",
};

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

const unlimited = s3Handler({
  authorize: () => ({ key: (file) => `files/${file.name}`, owner: "user-1" }),
  bucket,
  name: "files",
  secret,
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

const s3Urls: URL[] = [];

const s3Replies = (reply: () => Response) => {
  s3Calls.length = 0;
  s3Urls.length = 0;

  vi.stubGlobal("fetch", (input: URL, init: RequestInit) => {
    const url = new URL(input);

    s3Urls.push(url);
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

  const opened = yield* Schema.decodeUnknownEffect(openResponse)(json).pipe(
    Effect.orDie
  );

  return opened.grant;
});

const signedOf = (json: Schema.Json) =>
  Schema.decodeUnknownEffect(signResponse)(json).pipe(Effect.orDie);

afterEach(() => {
  vi.unstubAllGlobals();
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
        const { json } = yield* post(unlimited, {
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

        const { files } = yield* Schema.decodeUnknownEffect(startResponse)(
          json
        ).pipe(Effect.orDie);

        expect(files.map(({ partSize }) => partSize)).toStrictEqual([
          5_242_880, 26_843_546, 5_368_709_120,
        ]);
      })
  );

  it.effect(
    "grants each file the key authorize names, with the part size for its size",
    () =>
      Effect.gen(function* startUpload() {
        const authorize = vi.fn(
          (_batch: UploadBatch<undefined>, _context: undefined) => ({
            key: (file: ClaimedFile) => `avatars/user-1/${file.name}`,
            owner: "user-1",
          })
        );

        const handler = avatars({ authorize });

        const big = {
          name: "big.png",
          relativePath: null,
          size: 900_000,
          type: "image/png",
        };

        const { json, status } = yield* post(handler, {
          files: [photo, big],
          type: "start",
        });

        const { files } = yield* Schema.decodeUnknownEffect(startResponse)(
          json
        ).pipe(Effect.orDie);

        expect(status).toBe(200);
        expect(
          files.map(({ key, partSize }) => ({ key, partSize }))
        ).toStrictEqual([
          { key: "avatars/user-1/me.png", partSize: 5_242_880 },
          { key: "avatars/user-1/big.png", partSize: 5_242_880 },
        ]);
        expect(
          authorize.mock.calls.map(
            ([{ files: seen, input, request }, context]) => [
              seen,
              input,
              request.url,
              context,
            ]
          )
        ).toStrictEqual([
          [
            [
              { ...photo, meta: undefined },
              { ...big, meta: undefined },
            ],
            undefined,
            "https://app.example.com/api/uploads",
            undefined,
          ],
        ]);
      })
  );

  it.effect(
    "answers 403 forbidden with the message authorize denies with",
    () =>
      Effect.gen(function* deny() {
        const handler = avatars({
          authorize: () => ({ deny: "Please sign in" }),
        });

        expect(
          yield* post(handler, { files: [photo], type: "start" })
        ).toStrictEqual({
          json: deniedBody("Please sign in"),
          status: 403,
        });
      })
  );

  it.effect(
    "rethrows what authorize throws, so the framework logs it and answers 500",
    () =>
      Effect.gen(function* rethrow() {
        const failure = new Error("the database is down");

        const handler = avatars({
          authorize: () => {
            throw failure;
          },
        });

        expect(yield* thrown(handler, { files: [photo], type: "start" })).toBe(
          failure
        );
      })
  );

  it.effect("passes the route's context to authorize", () =>
    Effect.gen(function* withContext() {
      const handler = s3Handler({
        authorize: (_batch, locals: { readonly user: string | null }) =>
          locals.user === null
            ? { deny: "Please sign in" }
            : {
                key: () => `avatars/${locals.user}/me.png`,
                owner: locals.user,
              },
        bucket,
        name: "avatars",
        secret,
      });

      const answered = (user: string | null) =>
        Effect.promise(() =>
          handler(requestOf({ files: [photo], type: "start" }), { user })
        ).pipe(Effect.flatMap(answer));

      expect((yield* answered(null)).json).toStrictEqual(
        deniedBody("Please sign in")
      );
      expect((yield* answered("user-2")).json).toMatchObject({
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
            key: () => `projects/${input.projectId}/file`,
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
        ).toMatchObject({ files: [{ key: "projects/42/file" }] });
        expect(authorize.mock.calls[0]?.[0].input).toStrictEqual({
          projectId: 42,
        });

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
            message: "The upload was refused. Check the file and try again.",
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
          "huge.png is 1000001 bytes, over the limit of 1000000 bytes. Upload a smaller file.",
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
  ])("refuses $name with 400 before authorize runs", ({ files, json }) =>
    Effect.gen(function* refuseFiles() {
      const authorize = vi.fn(() => ({ key: () => "never", owner: "user-1" }));

      expect(
        yield* post(avatars({ authorize }), { files, type: "start" })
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
  ])("refuses $name with 400 bad_input", ({ body, detail }) =>
    Effect.gen(function* refuseBody() {
      expect(yield* post(avatars(), body)).toStrictEqual({
        json: {
          code: "bad_input",
          detail: `puppy/server could not read this request: ${detail}. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`,
          message: "The upload was refused. Check the file and try again.",
        },
        status: 400,
      });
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
          `puppy s3Handler: the key function returned ${JSON.stringify(key)} for me.png. Return a non-empty object key of well-formed Unicode without . or .. segments, such as "avatars/<user id>/<random id>".`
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
          `${bucket.endpoint}/avatars/user-1/me.png`
        );
        expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
          "content-length;content-type;host"
        );
        expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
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

  it.effect.each([
    {
      name: "a grant whose payload was edited",
      tamper: (grant: string) =>
        `${grant.slice(0, 4)}${grant[4] === "x" ? "y" : "x"}${grant.slice(5)}`,
    },
    {
      name: "a grant without a signature",
      tamper: (grant: string) => grant.split(".")[0] ?? "",
    },
    { name: "a value that is no grant", tamper: () => "not-a-grant" },
  ])("refuses $name with 403", ({ tamper }) =>
    Effect.gen(function* tampered() {
      const handler = avatars();
      const grant = yield* grantOf(handler);

      expect(
        yield* post(handler, {
          grant: tamper(grant),
          operation: "putObject",
          type: "sign",
        })
      ).toStrictEqual({
        json: {
          code: "forbidden",
          detail:
            "The upload grant is not valid for this route. Retry the file to start the upload again.",
          message: "The upload was not allowed. Try again.",
        },
        status: 403,
      });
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
        bucket: { ...bucket, endpoint: "https://other.s3.amazonaws.com" },
      },
    },
  ])("refuses a grant sealed by a handler with $name", ({ overrides }) =>
    Effect.gen(function* foreignGrant() {
      const grant = yield* grantOf(avatars());

      expect(
        (yield* post(avatars(overrides), {
          grant,
          operation: "putObject",
          type: "sign",
        })).status
      ).toBe(403);
    })
  );

  it.effect("presigns no URL that outlives its grant", () =>
    Effect.gen(function* cappedLifetime() {
      yield* fakeTime;

      const handler = avatars();
      const grant = yield* grantOf(handler);

      yield* advance(24 * 60 * 60 * 1000 - 60_000);

      const { json } = yield* post(handler, {
        grant,
        operation: "putObject",
        type: "sign",
      });

      const signed = yield* signedOf(json);

      expect(new URL(signed.url).searchParams.get("X-Amz-Expires")).toBe("60");
    }).pipe(Effect.scoped)
  );

  it.effect("refuses a grant in the last second of its 24 hours", () =>
    Effect.gen(function* expired() {
      yield* fakeTime;

      const handler = avatars();
      const grant = yield* grantOf(handler);

      const sign = post(handler, {
        grant,
        operation: "putObject",
        type: "sign",
      });

      yield* advance(24 * 60 * 60 * 1000 - 1000);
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
        message:
          "puppy s3Handler could not create the multipart upload of avatars/user-1/me.png: S3 answered 403 AccessDenied. Check bucket.credentials, and that they may write to the bucket.",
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

    return (yield* signedOf(json)).headers["content-type"];
  });

  it.effect.each([
    {
      file: { name: "me.png", relativePath: null, size: 4, type: "IMAGE/PNG" },
      signed: "image/png",
    },
    {
      file: {
        name: "me.png",
        relativePath: null,
        size: 4,
        type: "image/png;x=,text/html",
      },
      signed: "image/png",
    },
  ])("signs $file.type as $signed", ({ file, signed }) =>
    Effect.gen(function* signTheMediaType() {
      expect(yield* signedType(avatars(), file)).toBe(signed);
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

  it.effect(
    "signs application/octet-stream for a file accept takes only by its extension",
    () =>
      Effect.gen(function* byExtension() {
        expect(
          yield* signedType(avatars({ accept: [".png"] }), {
            name: "x.png",
            relativePath: null,
            size: 4,
            type: "text/html",
          })
        ).toBe("application/octet-stream");
      })
  );

  it.effect("signs the file's own type when the route has no accept", () =>
    Effect.gen(function* anyType() {
      expect(
        yield* signedType(unlimited, {
          name: "a.pdf",
          relativePath: null,
          size: 4,
          type: "application/pdf",
        })
      ).toBe("application/pdf");
    })
  );
});

describe("s3Handler options", () => {
  it.effect("denies when authorize returns both key and deny", () =>
    Effect.gen(function* keyAndDeny() {
      const handler = avatars({
        // SAFETY: the test sends the shape a JavaScript caller could return.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
        authorize: () => ({ deny: "Banned", key: () => "a" }) as never,
      });

      expect(
        yield* post(handler, { files: [photo], type: "start" })
      ).toStrictEqual({
        json: deniedBody("Banned"),
        status: 403,
      });
    })
  );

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
          bucket: {
            ...bucket,
            credentials: () => {
              calls += 1;

              return calls === 1 ? first : second;
            },
          },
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

  it.effect.each([
    {
      detail: `huge.bin is ${5 * 1024 ** 4 + 1} bytes, and S3 stores objects of at most ${5 * 1024 ** 4} bytes (5 TiB). Upload a smaller file.`,
      file: {
        name: "huge.bin",
        relativePath: null,
        size: 5 * 1024 ** 4 + 1,
        type: "image/png",
      },
      name: "a start over 5 TiB",
    },
  ])("refuses $name with too_large", ({ detail, file }) =>
    Effect.gen(function* overS3Limit() {
      expect(
        yield* post(unlimited, {
          files: [file],
          type: "start",
        })
      ).toStrictEqual({
        json: {
          code: "too_large",
          detail,
          message: "This file is too large to upload.",
        },
        status: 400,
      });
    })
  );

  it.effect("refuses to sign one PUT over 5 GiB, pointing at multipart", () =>
    Effect.gen(function* overPutLimit() {
      const handler = unlimited;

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

  it("throws a TypeError naming a secret under 32 bytes", () => {
    expect(() => avatars({ secret: "short" })).toThrow(
      new TypeError(
        'puppy s3Handler options are not valid: it has 5 bytes, and puppy needs at least 32. Generate one with `openssl rand -base64 32` and pass it from an environment variable such as PUPPY_SECRET.\n  at ["secret"]'
      )
    );
  });

  it.each([
    {
      make: () => avatars({ name: "" }),
      message:
        'puppy s3Handler options are not valid: it is empty. Give each route its own name, such as "avatars", so that a grant from one route never runs the onUploaded or verify of another.\n  at ["name"]',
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
        'puppy s3Handler options are not valid: name is missing. Give each route its own name, such as "avatars", so that a grant from one route never runs the onUploaded or verify of another.\n  at ["name"]',
      name: "no name",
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
          "puppy s3Handler: authorize must return { owner, key }, with the id of the user who uploads as owner and a function that names each file's object as key, or { deny } with the message to show."
        )
      );
    })
  );
});

const stored =
  (headers: Readonly<Record<string, string>>, status = 200) =>
  () =>
    new Response(null, { headers, status });

const pngObject = stored({
  "content-length": "10",
  "content-type": "image/png",
});

const verified = (
  handler: ReturnType<typeof avatars>,
  token: string,
  owner = "user-1"
) => settled(() => handler.verify(token, { owner }));

const invalidToken = new UploadRefusedError(
  "forbidden",
  "The upload token is not valid for this route. Send the token s3Upload answered for a file uploaded through this route."
);

describe("s3Handler verify", () => {
  it.effect(
    "answers the granted key, size and type once one HEAD finds that object at S3",
    () =>
      Effect.gen(function* verifyUpload() {
        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(pngObject);

        expect(yield* verified(handler, token)).toStrictEqual({
          key: "avatars/user-1/me.png",
          size: 10,
          type: "image/png",
        });
        expect(s3Calls).toStrictEqual(["HEAD /avatars/user-1/me.png?  host"]);
        expect(s3Urls[0]?.searchParams.get("X-Amz-Expires")).toBe("60");
      })
  );

  it.effect("takes a token from a route with the same per-file rules", () =>
    Effect.gen(function* sameRules() {
      const token = yield* grantOf(avatars());

      s3Replies(pngObject);

      expect(yield* verified(avatars({ maxFiles: 1 }), token)).toStrictEqual({
        key: "avatars/user-1/me.png",
        size: 10,
        type: "image/png",
      });
    })
  );

  it.effect(
    "takes a token from a route that lists the same accept in another order",
    () =>
      Effect.gen(function* reordered() {
        const token = yield* grantOf(
          avatars({ accept: ["image/webp", "image/png"] })
        );

        s3Replies(pngObject);

        expect(
          yield* verified(
            avatars({ accept: ["image/png", "image/webp"] }),
            token
          )
        ).toStrictEqual({
          key: "avatars/user-1/me.png",
          size: 10,
          type: "image/png",
        });
      })
  );

  it.effect.each([
    {
      name: "a token whose payload was edited",
      tamper: (token: string) =>
        `${token.slice(0, 4)}${token[4] === "x" ? "y" : "x"}${token.slice(5)}`,
    },
    { name: "a value that is no token", tamper: () => "not-a-token" },
  ])("refuses $name as forbidden, without asking S3", ({ tamper }) =>
    Effect.gen(function* forged() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      s3Replies(pngObject);

      expect(yield* verified(handler, tamper(token))).toStrictEqual(
        invalidToken
      );
      expect(s3Calls).toStrictEqual([]);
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

  it.effect.each([
    { name: "another accept list", overrides: { accept: ["image/png"] } },
    { name: "another maxSize", overrides: { maxSize: "2MB" as const } },
    {
      name: "the same rules and another name",
      overrides: { name: "logos" },
    },
  ])(
    "refuses a token sealed by a route with $name as forbidden",
    ({ overrides }) =>
      Effect.gen(function* otherRules() {
        const token = yield* grantOf(avatars(overrides));

        s3Replies(pngObject);

        expect(yield* verified(avatars(), token)).toStrictEqual(invalidToken);
      })
  );

  it.effect.each(
    (["sign", "open"] as const).flatMap((type) => [
      { other: "other rules", overrides: { maxSize: "2MB" as const }, type },
      {
        other: "the same rules and another name",
        overrides: { name: "logos" },
        type,
      },
    ])
  )(
    "refuses to $type with a grant from a route with $other",
    ({ overrides, type }) =>
      Effect.gen(function* otherRoute() {
        const grant = yield* grantOf(avatars(overrides));

        s3Replies(created);

        expect(
          yield* post(
            avatars(),
            type === "open"
              ? { grant, type }
              : { grant, operation: "putObject", type }
          )
        ).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "The upload grant is not valid for this route. Retry the file to start the upload again.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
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
      headers: { "content-length": "11", "content-type": "image/png" },
      held: "11 bytes of image/png",
    },
    {
      headers: { "content-length": "10", "content-type": "image/jpeg" },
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
    "rejects with an Error that names the permissions when S3 answers 403",
    () =>
      Effect.gen(function* denied() {
        const handler = avatars();
        const token = yield* grantOf(handler);

        s3Replies(stored({}, 403));

        expect(yield* verified(handler, token)).toMatchObject({
          message:
            "puppy s3Handler could not check the object at avatars/user-1/me.png: S3 answered 403. Check bucket.credentials, and that they may read the bucket with s3:GetObject, plus s3:ListBucket so that a missing object answers 404 rather than 403.",
        });
      })
  );

  it.effect("throws a TypeError when the owner to check is empty", () =>
    Effect.gen(function* emptyOwner() {
      const handler = avatars();
      const token = yield* grantOf(handler);

      expect(yield* verified(handler, token, "")).toStrictEqual(
        new TypeError(
          "puppy s3Handler: verify needs { owner }, a non-empty string that names the user who saves the upload, as authorize returned it."
        )
      );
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

  const { files } = yield* Schema.decodeUnknownEffect(startResponse)(json).pipe(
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

const confirmsAt = (handler: (request: Request) => Promise<Response>) =>
  post(handler, { files: [photo], type: "start" }).pipe(
    Effect.flatMap(({ json }) =>
      Schema.decodeUnknownEffect(startResponse)(json)
    ),
    Effect.map(({ complete }) => complete),
    Effect.orDie
  );

describe("s3Handler complete", () => {
  it.effect(
    "answers complete: true at start only when the route has onUploaded",
    () =>
      Effect.gen(function* advertise() {
        expect([
          yield* confirmsAt(avatars()),
          yield* confirmsAt(avatars({ onUploaded: () => ({ saved: true }) })),
        ]).toStrictEqual([false, true]);
      })
  );

  it.effect(
    "runs onUploaded once with the stored object, the grant's owner, the request and the route's context, and answers its data",
    () =>
      Effect.gen(function* confirm() {
        const onUploaded = vi.fn(
          (
            uploaded: Parameters<
              NonNullable<
                S3HandlerOptions<undefined, Locals, unknown>["onUploaded"]
              >
            >[0],
            _locals: Locals
          ) => Promise.resolve({ saved: uploaded.object.key })
        );

        const handler = confirming(onUploaded);
        const grant = yield* startedAt(handler);
        const request = requestOf({ grant, type: "complete" });

        s3Replies(pngObject);

        expect(yield* completedAt(handler, grant, request)).toStrictEqual({
          json: { data: { saved: "avatars/user-1/me.png" } },
          status: 200,
        });
        expect(s3Calls).toStrictEqual(["HEAD /avatars/user-1/me.png?  host"]);
        expect(
          onUploaded.mock.calls.map(([uploaded, locals]) => [
            uploaded.object,
            uploaded.owner,
            uploaded.request === request,
            locals,
          ])
        ).toStrictEqual([
          [
            { key: "avatars/user-1/me.png", size: 10, type: "image/png" },
            "user-1",
            true,
            { user: "user-2" },
          ],
        ]);

        const [uploaded] = onUploaded.mock.calls[0] ?? [];

        const read = new URL(
          yield* Effect.promise(
            () => uploaded?.url("avatars/user-1/me.png") ?? Promise.resolve("")
          )
        );

        expect([
          read.pathname,
          read.searchParams.get("X-Amz-Expires"),
        ]).toStrictEqual(["/avatars/user-1/me.png", "3600"]);
      })
  );

  it.effect.each([
    {
      detail:
        "The upload grant is not valid for this route. Retry the file to start the upload again.",
      name: "a grant whose payload was edited",
      tamper: (grant: string) =>
        `${grant.slice(0, 4)}${grant[4] === "x" ? "y" : "x"}${grant.slice(5)}`,
      wait: 0,
    },
    {
      detail:
        "The upload grant expired. Retry the file to start the upload again.",
      name: "a grant 24 hours old",
      tamper: (grant: string) => grant,
      wait: 24 * 60 * 60 * 1000,
    },
  ])(
    "refuses $name as forbidden, without asking S3 or running onUploaded",
    ({ detail, tamper, wait }) =>
      Effect.gen(function* refused() {
        yield* fakeTime;

        const onUploaded = vi.fn(() => ({ saved: true }));
        const handler = confirming(onUploaded);
        const grant = yield* startedAt(handler);

        s3Replies(pngObject);
        yield* advance(wait);

        expect(yield* completedAt(handler, tamper(grant))).toStrictEqual({
          json: {
            code: "forbidden",
            detail,
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
        expect([s3Calls, onUploaded.mock.calls]).toStrictEqual([[], []]);
      }).pipe(Effect.scoped)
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
      reply: stored({ "content-length": "11", "content-type": "image/png" }),
    },
    {
      detail:
        "The object S3 holds at avatars/user-1/me.png does not match the upload, so the file uploads again.",
      name: "an object of another type",
      reply: stored({ "content-length": "10", "content-type": "image/jpeg" }),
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

  it.effect(
    "rethrows what onUploaded throws, so the framework logs it and answers 500",
    () =>
      Effect.gen(function* rethrow() {
        const failure = new Error("the database is down");

        const handler = confirming(() => {
          throw failure;
        });

        const grant = yield* startedAt(handler);

        s3Replies(pngObject);

        expect(
          yield* settled(() =>
            handler(requestOf({ grant, type: "complete" }), { user: "user-1" })
          )
        ).toBe(failure);
      })
  );

  it.effect(
    "refuses a grant from a route with the same rules and another name, without running its onUploaded",
    () =>
      Effect.gen(function* otherRoute() {
        const onUploaded = vi.fn(() => ({ logo: true }));

        const logos = avatars({
          authorize: () => ({ deny: "Only admins set the logo." }),
          name: "logos",
          onUploaded,
        });

        const grant = yield* grantOf(avatars());

        s3Replies(pngObject);

        expect(yield* post(logos, { grant, type: "complete" })).toStrictEqual({
          json: {
            code: "forbidden",
            detail:
              "The upload grant is not valid for this route. Retry the file to start the upload again.",
            message: "The upload was not allowed. Try again.",
          },
          status: 403,
        });
        expect([s3Calls, onUploaded.mock.calls]).toStrictEqual([[], []]);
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

const readUrl = (
  key: string,
  reading?: { readonly expiresIn?: number | undefined }
) =>
  Effect.promise(() => avatars().url(key, reading)).pipe(
    Effect.map((url) => {
      const signed = new URL(url);

      return {
        expires: signed.searchParams.get("X-Amz-Expires"),
        object: `${signed.origin}${signed.pathname}`,
        signedHeaders: signed.searchParams.get("X-Amz-SignedHeaders"),
      };
    })
  );

const unreadable = (key: string, reading?: { readonly expiresIn?: number }) =>
  settled(() => avatars().url(key, reading));

const inFolder = (relativePath: string | null, name = "me.png"): Claim => ({
  ...photo,
  name,
  relativePath,
});

const keysOf = (json: Schema.Json) =>
  Schema.decodeUnknownEffect(startResponse)(json).pipe(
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
    "passes each file's relativePath to authorize and key, so a key keeps the folder",
    () =>
      Effect.gen(function* keepFolders() {
        const seen: (string | null)[] = [];

        const handler = avatars({
          authorize: ({ files }) => {
            seen.push(...files.map(({ relativePath }) => relativePath));

            return {
              key: (file) =>
                `avatars/user-1/${file.relativePath ?? `loose/${file.name}`}`,
              owner: "user-1",
            };
          },
        });

        const { json } = yield* post(handler, {
          files: [inFolder("trip/day-1/me.png"), inFolder(null)],
          type: "start",
        });

        expect([seen, yield* keysOf(json)]).toStrictEqual([
          ["trip/day-1/me.png", null],
          ["avatars/user-1/trip/day-1/me.png", "avatars/user-1/loose/me.png"],
        ]);
      })
  );

  it.effect(
    "takes a relativePath of 1024 characters, counting a character outside the Basic Multilingual Plane as one",
    () =>
      Effect.gen(function* longPath() {
        const relativePath = `${"📷".repeat(1018)}/a.png`;

        const { json } = yield* post(unlimited, {
          files: [inFolder(relativePath)],
          type: "start",
        });

        expect(yield* keysOf(json)).toStrictEqual(["files/me.png"]);
      })
  );

  it.effect.each([
    { name: "a leading slash", relativePath: "/trip/me.png" },
    { name: "an empty segment", relativePath: "trip//me.png" },
    { name: "a .. segment", relativePath: "trip/../me.png" },
    { name: "a . segment", relativePath: "./me.png" },
    { name: "an empty path", relativePath: "" },
    {
      name: "a path over 1024 characters",
      problem: tooLong,
      relativePath: "a".repeat(1025),
    },
    {
      name: "a path over 1024 characters outside the Basic Multilingual Plane",
      problem: tooLong,
      relativePath: "📷".repeat(1025),
    },
  ])(
    "refuses a relativePath with $name with 400 before authorize runs",
    ({ problem, relativePath }) =>
      Effect.gen(function* badPath() {
        const authorize = vi.fn(() => ({
          key: () => "never",
          owner: "user-1",
        }));

        expect(
          yield* post(avatars({ authorize }), {
            files: [inFolder(relativePath)],
            type: "start",
          })
        ).toStrictEqual({
          json: {
            code: "bad_input",
            detail: `puppy/server could not read this request: ${problem ?? notInFolder(relativePath)}\n  at ["files"][0]["relativePath"]. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`,
            message: refusedMessage,
          },
          status: 400,
        });
        expect(authorize).not.toHaveBeenCalled();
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
    "parses each file's meta with the meta schema before authorize and key see it",
    () =>
      Effect.gen(function* parseMeta() {
        const authorize = vi.fn(
          ({ files }: UploadBatch<undefined, { readonly rating: number }>) => ({
            key: (file: ClaimedFile<{ readonly rating: number }>) =>
              `rated/${file.meta.rating + 1}/${file.name}`,
            owner: `${files.length} files`,
          })
        );

        const { json } = yield* post(ratedRoute({ authorize }), {
          files: [{ ...photo, meta: { rating: "4" } }],
          type: "start",
        });

        expect([
          authorize.mock.calls.map(([{ files }]) => files),
          yield* keysOf(json),
        ]).toStrictEqual([
          [[{ ...photo, meta: { rating: 4 } }]],
          ["rated/5/me.png"],
        ]);
      })
  );

  it.effect.each([
    {
      detail:
        "The meta of trip/me.png is not valid: rating: Expected string. Set meta that matches the meta schema of this route.",
      meta: { rating: 4 },
      name: "meta the schema refuses",
    },
    {
      detail:
        "The meta of trip/me.png is not valid: Expected object. Set meta that matches the meta schema of this route.",
      meta: undefined,
      name: "no meta at a route whose schema needs it",
    },
    {
      detail:
        "The meta of trip/me.png is 5013 bytes of JSON, and this route takes at most 4096. Keep large values out of meta, and send an id the backend can look up instead.",
      meta: { rating: "4".repeat(5000) },
      name: "meta over 4096 bytes of JSON",
    },
  ])("refuses $name with 400 before authorize runs", ({ detail, meta }) =>
    Effect.gen(function* badMeta() {
      const authorize = vi.fn(() => ({ key: () => "never", owner: "user-1" }));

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
        json: { code: "bad_input", detail, message: refusedMessage },
        status: 400,
      });
      expect(authorize).not.toHaveBeenCalled();
    })
  );

  it.effect(
    "drops the meta the browser sends to a route without a meta schema",
    () =>
      Effect.gen(function* dropMeta() {
        const authorize = vi.fn((_batch: UploadBatch<undefined>) => ({
          key: () => "avatars/user-1/me.png",
          owner: "user-1",
        }));

        const onUploaded = vi.fn((_uploaded: Uploaded) => ({
          saved: true,
        }));

        const handler = s3Handler({
          authorize,
          bucket,
          name: "avatars",
          onUploaded,
          secret,
        });

        const grant = yield* grantOf(handler, {
          ...photo,
          meta: { rating: "4".repeat(5000) },
        });

        s3Replies(pngObject);

        yield* post(handler, { grant, type: "complete" });

        expect([
          authorize.mock.calls.map(([{ files }]) => files),
          onUploaded.mock.calls.map(([{ meta }]) => meta),
        ]).toStrictEqual([[[{ ...photo, meta: undefined }]], [undefined]]);
      })
  );

  it.effect(
    "runs onUploaded with the meta the grant carried, parsed by the meta schema",
    () =>
      Effect.gen(function* metaInGrant() {
        const onUploaded = vi.fn(
          (_uploaded: Uploaded<{ readonly rating: number }>) => ({
            saved: true,
          })
        );

        const handler = ratedRoute({ onUploaded });

        const grant = yield* grantOf(handler, {
          ...photo,
          meta: { rating: "4" },
        });

        s3Replies(pngObject);

        expect(yield* post(handler, { grant, type: "complete" })).toStrictEqual(
          { json: { data: { saved: true } }, status: 200 }
        );
        expect(
          onUploaded.mock.calls.map(([{ meta, object }]) => [object.key, meta])
        ).toStrictEqual([["rated/4/me.png", { rating: 4 }]]);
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
});

describe("s3Handler url", () => {
  it.effect(
    "presigns a GET of the key in the route's bucket for an hour, and sends no request",
    () =>
      Effect.gen(function* hourUrl() {
        s3Replies(pngObject);

        expect(yield* readUrl("avatars/user-1/me.png")).toStrictEqual({
          expires: "3600",
          object: `${bucket.endpoint}/avatars/user-1/me.png`,
          signedHeaders: "host",
        });
        expect(s3Calls).toStrictEqual([]);
      })
  );

  it.effect("presigns for an hour when expiresIn is undefined", () =>
    Effect.gen(function* undefinedUrl() {
      expect(yield* readUrl("a.png", { expiresIn: undefined })).toStrictEqual({
        expires: "3600",
        object: `${bucket.endpoint}/a.png`,
        signedHeaders: "host",
      });
    })
  );

  it.effect("presigns for the expiresIn it is given", () =>
    Effect.gen(function* weekUrl() {
      expect(yield* readUrl("a.png", { expiresIn: 604_800 })).toStrictEqual({
        expires: "604800",
        object: `${bucket.endpoint}/a.png`,
        signedHeaders: "host",
      });
    })
  );

  it.effect.each([0, 1.5, 604_801])(
    "throws a TypeError for an expiresIn of %s",
    (expiresIn) =>
      Effect.gen(function* badLifetime() {
        expect(yield* unreadable("a.png", { expiresIn })).toStrictEqual(
          new TypeError(
            `puppy s3Handler: url options are not valid: expiresIn is ${expiresIn}, and url takes a whole number of seconds from 1 to 604800 (7 days), such as 3600 for an hour.\n  at ["expiresIn"]`
          )
        );
      })
  );

  it.effect("throws a TypeError for a key with a .. segment", () =>
    Effect.gen(function* badKey() {
      expect(yield* unreadable("avatars/../secrets")).toStrictEqual(
        new TypeError(
          'puppy s3Handler: url got the key "avatars/../secrets". Pass a non-empty object key of well-formed Unicode without . or .. segments, such as the key verify answered.'
        )
      );
    })
  );
});
