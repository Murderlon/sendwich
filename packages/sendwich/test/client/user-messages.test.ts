import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { httpUpload, s3Upload, tusUpload } from "sendwich/client";
import type { UploadError, UploadHandle, UploadResult } from "sendwich/client";
import { s3Bucket, s3Handler, UploadRefusedError } from "sendwich/server";
import { vi } from "vitest";

import {
  advance,
  fakeTime,
  presignedFor,
  receiver,
  run,
  textFile,
} from "./fixtures.js";

const endpoint = "https://api.example.com/photos";

const app = "https://app.example.com/api/uploads";

const bucket = s3Bucket({
  credentials: {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  },
  endpoint: "https://photos.s3.us-east-1.amazonaws.com",
  region: "us-east-1",
});

const secret = "a test secret that is at least 32 bytes long";

const leaks = [
  { name: "a URL", pattern: /:\/\/|www\.|\/[\w-]+\//u },
  { name: "a status number", pattern: /\b[1-5]\d{2}\b/u },
  {
    name: "an option name",
    pattern:
      /\b(?:accept|authorize|body|bucket|cors|endpoint|errormessage|etag|field|fields|grant|headers|httpupload|key|maxfiles|maxsize|method|multipart|onuploaded|option|sendwich|s3|s3handler|s3upload|timeout|token|transform|uploadid|url)\b/iu,
  },
  { name: "a code identifier", pattern: /\b[a-z]+_[a-z]+\b|\b[a-z]+[A-Z]\w*/u },
];

const leaksOf = ({ message }: { readonly message: string }) =>
  leaks.flatMap(({ name, pattern }) => (pattern.test(message) ? [name] : []));

const errorOf = <Result, Meta>({
  failed,
}: UploadResult<Result, Meta>): UploadError | null => failed[0]?.error ?? null;

const failing = <Result, Meta>(
  handle: UploadHandle<Result, Meta, undefined>,
  files: readonly File[] = [textFile("a.txt", "text/plain")]
) =>
  run(handle.upload, files, { retry: { attempts: 1 } }).pipe(
    Effect.map(errorOf)
  );

const answering = (reply: (request: Request) => Response | Promise<Response>) =>
  Effect.sync(() => {
    vi.stubGlobal("fetch", (input: Request | URL, init?: RequestInit) =>
      Promise.resolve(reply(new Request(input, init)))
    );
  });

const unreachable = Effect.sync(() => {
  vi.stubGlobal("fetch", () =>
    Promise.reject(new TypeError("Failed to fetch"))
  );
});

const s3Error = (status: number, code: string) =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>The bucket https://photos.s3.amazonaws.com said no</Message></Error>`,
    { status }
  );

const signing = (multipart = false) =>
  s3Upload({
    key: () => "notes/a.txt",
    multipart,
    sign: (request) => presignedFor(request),
  });

const initiated = () =>
  new Response(
    "<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>"
  );

const multipartAnswer = (complete: () => Response) => (request: Request) => {
  if (request.method !== "POST") {
    return new Response(null, { headers: { etag: '"1"' } });
  }

  return new URL(request.url).searchParams.has("uploads")
    ? initiated()
    : complete();
};

const s3Cases = [
  ...(
    [
      [403, "AccessDenied"],
      [400, "EntityTooLarge"],
      [400, "RequestTimeout"],
      [503, "SlowDown"],
      [404, "NoSuchUpload"],
      [400, "InvalidArgument"],
    ] as const
  ).map(
    ([status, code]) =>
      [
        `S3 answered ${status} ${code}`,
        answering(() => s3Error(status, code)).pipe(
          Effect.andThen(failing(signing()))
        ),
      ] as const
  ),
  [
    "S3 answered a 200 error document to complete",
    answering(multipartAnswer(() => s3Error(200, "InternalError"))).pipe(
      Effect.andThen(failing(signing(true)))
    ),
  ],
  [
    "S3 created a multipart upload without an UploadId",
    answering(() => new Response("<Nothing/>")).pipe(
      Effect.andThen(failing(signing(true)))
    ),
  ],
  [
    "S3 hid the ETag of a part",
    answering((request) =>
      request.method === "POST" ? initiated() : new Response(null)
    ).pipe(Effect.andThen(failing(signing(true)))),
  ],
  ["S3 never answered", unreachable.pipe(Effect.andThen(failing(signing())))],
  [
    "sign answered a url with a user name",
    failing(
      s3Upload({
        key: () => "notes/a.txt",
        sign: () => ({ url: "https://user:pass@photos.example.com/a.txt" }),
      })
    ),
  ],
  [
    "sign threw",
    failing(
      s3Upload({
        sign: () => {
          throw new Error(
            "the signing backend at https://sign.example.com is down"
          );
        },
      })
    ),
  ],
  [
    "sign denied the request",
    failing(
      s3Upload({
        sign: () => ({ deny: "You cannot add more notes." }),
      })
    ),
  ],
  [
    "key answered an empty key",
    failing(s3Upload({ key: () => "", sign: presignedFor })),
  ],
  [
    "key named two files one key",
    failing(s3Upload({ key: () => "notes/a.txt", sign: presignedFor }), [
      textFile("a.txt", "text/plain"),
      textFile("b.txt", "text/plain"),
    ]),
  ],
  [
    "multipart answered no boolean",
    failing(
      s3Upload({
        // SAFETY: the test sends the answer a JavaScript caller could return.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
        multipart: () => "yes" as never,
        sign: presignedFor,
      })
    ),
  ],
] as const;

const httpOwnCases = [
  [
    "the endpoint never answered",
    unreachable.pipe(Effect.andThen(failing(httpUpload({ url: endpoint })))),
  ],
  [
    "nothing moved for the timeout",
    Effect.suspend(() => {
      receiver(() => "hold");

      return failing(httpUpload({ timeout: 1, url: endpoint }));
    }),
  ],
  [
    "headers threw",
    failing(
      httpUpload({
        headers: () => {
          throw new Error(
            "the token store at https://auth.example.com is down"
          );
        },
        url: endpoint,
      })
    ),
  ],
  [
    "fields answered no object",
    failing(
      httpUpload({
        // SAFETY: the test sends the answer a JavaScript caller could return.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
        fields: () => "caption" as never,
        url: endpoint,
      })
    ),
  ],
  ["the url does not resolve", failing(httpUpload({ url: "/photos" }))],
  [
    "url threw",
    failing(
      httpUpload({
        url: () => {
          throw new Error("no route at https://api.example.com/photos/");
        },
      })
    ),
  ],
  [
    "url answered an empty url",
    Effect.sync(() => {
      vi.stubGlobal("location", {
        href: "https://app.example.com/albums",
        origin: "https://app.example.com",
      });
    }).pipe(
      Effect.andThen(answering(() => Response.json({}))),
      Effect.andThen(failing(httpUpload({ url: () => "" })))
    ),
  ],
  [
    "url answered no url",
    failing(
      httpUpload({
        // SAFETY: the test sends the answer a JavaScript caller could return.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the test forges an answer the types reject
        url: () => 404 as never,
      })
    ),
  ],
  [
    "fields rejected",
    failing(
      httpUpload({
        fields: () =>
          Promise.reject(new Error("the album at /albums/7 is gone")),
        url: endpoint,
      })
    ),
  ],
  [
    "errorMessage threw",
    answering(() => Response.json({}, { status: 403 })).pipe(
      Effect.andThen(
        failing(
          httpUpload({
            errorMessage: () => {
              throw new Error("the copy at https://cms.example.com is gone");
            },
            url: endpoint,
          })
        )
      )
    ),
  ],
  [
    "the endpoint denied the upload",
    answering(() =>
      Response.json({ deny: "Sign in to attach files." }, { status: 401 })
    ).pipe(Effect.andThen(failing(httpUpload({ url: endpoint })))),
  ],
  [
    "the input getter threw",
    Effect.gen(function* inputThrew() {
      const uploader = httpUpload({ url: endpoint }).uploader({
        input: () => {
          throw new Error("the form at https://app.example.com is gone");
        },
      });

      uploader.add([textFile("a.txt", "text/plain")]);

      return errorOf(yield* run(uploader.upload));
    }),
  ],
  [
    "the transform threw",
    answering(() => Response.json({})).pipe(
      Effect.andThen(
        Effect.gen(function* transformThrew() {
          const uploader = httpUpload({ url: endpoint }).uploader({
            transform: () => {
              throw new Error("canvas at https://cdn.example.com is gone");
            },
          });

          uploader.add([textFile("a.txt", "text/plain")]);

          return errorOf(yield* run(uploader.upload));
        })
      )
    ),
  ],
] as const;

const routeCases = [
  [
    "the route answered 404 without a refusal",
    answering(() => new Response("Not Found", { status: 404 })).pipe(
      Effect.andThen(failing(s3Upload({ endpoint: app })))
    ),
  ],
  [
    "the route answered 503 without a refusal",
    answering(() => new Response("busy", { status: 503 })).pipe(
      Effect.andThen(failing(s3Upload({ endpoint: app })))
    ),
  ],
  [
    "the route answered an unreadable body",
    answering(() => Response.json({ files: "none" })).pipe(
      Effect.andThen(failing(s3Upload({ endpoint: app })))
    ),
  ],
  [
    "the route granted another number of files",
    answering(() =>
      Response.json({
        complete: false,
        files: ["a", "b"].map((grant) => ({
          grant,
          key: `notes/${grant}.txt`,
          partSize: 5_242_880,
        })),
      })
    ).pipe(Effect.andThen(failing(s3Upload({ endpoint: app })))),
  ],
  ["the endpoint does not resolve", failing(s3Upload({ endpoint: "/api" }))],
  [
    "the route's headers rejected",
    failing(
      s3Upload({
        endpoint: app,
        headers: () =>
          Promise.reject(
            new Error("the session at https://auth.example.com expired")
          ),
      })
    ),
  ],
  [
    "meta held a value JSON cannot carry",
    run(
      s3Upload({ endpoint: app }).upload,
      [textFile("a.txt", "text/plain")],
      // @ts-expect-error -- the test sends meta JSON cannot carry to a route without a meta schema, as a JavaScript caller could, which the types reject.
      { meta: () => ({ count: 1n }), retry: { attempts: 1 } }
    ).pipe(Effect.map(errorOf)),
  ],
] as const;

const photo = {
  name: "me.png",
  relativePath: null,
  size: 10,
  type: "image/png",
};

const route = (overrides: Partial<Parameters<typeof s3Handler>[0]> = {}) =>
  s3Handler({
    accept: ["image/*"],
    authorize: () => ({
      key: (file) => `avatars/user-1/${file.name}`,
      owner: "user-1",
    }),
    bucket,
    maxFiles: 1,
    maxSize: "1MB",
    name: "avatars",
    secret,
    ...overrides,
  });

const postedText = (
  handler: (request: Request) => Promise<Response>,
  body: string
) => Effect.promise(() => handler(new Request(app, { body, method: "POST" })));

const posted = (
  handler: (request: Request) => Promise<Response>,
  body: Readonly<Record<string, Schema.Json>>
) => postedText(handler, JSON.stringify(body));

const decodeGrant = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Tuple([Schema.Struct({ grant: Schema.String })]),
  })
);

const decodeOpened = Schema.decodeUnknownSync(
  Schema.Struct({ grant: Schema.String })
);

const grantOf = (
  handler: (request: Request) => Promise<Response>,
  file: Schema.Json = photo
) =>
  posted(handler, { files: [file], type: "start" }).pipe(
    Effect.flatMap((response) => Effect.promise(() => response.json())),
    Effect.map((json) => decodeGrant(json).files[0].grant)
  );

const s3Stub = (head: Response) =>
  answering((request) => (request.method === "HEAD" ? head : initiated()));

const confirming = route({ onUploaded: () => ({ saved: true }) });

const unlimited = s3Handler({
  authorize: () => ({ key: (file) => `files/${file.name}`, owner: "user-1" }),
  bucket,
  name: "files",
  secret,
});

const rated = (confirms = false) =>
  s3Handler({
    authorize: () => ({ key: () => "rated/me.png", owner: "user-1" }),
    bucket,
    meta: Schema.toStandardSchemaV1(
      Schema.Struct({ rating: Schema.NumberFromString })
    ),
    name: "rated",
    secret,
    ...(confirms && { onUploaded: () => ({ saved: true }) }),
  });

const redeployed = s3Handler({
  authorize: () => ({ key: () => "rated/me.png", owner: "user-1" }),
  bucket,
  meta: Schema.toStandardSchemaV1(
    Schema.Struct({ stars: Schema.NumberFromString })
  ),
  name: "rated",
  onUploaded: () => ({ saved: true }),
  secret,
});

const refusals = [
  ["a body that is not JSON", postedText(route(), "not json")],
  ["a body over 16 MiB", postedText(route(), " ".repeat(16 * 1024 ** 2 + 1))],
  ["a start without files", posted(route(), { type: "start" })],
  [
    "more files than maxFiles",
    posted(route(), { files: [photo, photo], type: "start" }),
  ],
  [
    "a type accept leaves out",
    posted(route(), {
      files: [{ ...photo, type: "text/plain" }],
      type: "start",
    }),
  ],
  [
    "a file over maxSize",
    posted(route(), { files: [{ ...photo, size: 2_000_000 }], type: "start" }),
  ],
  [
    "a file over 5 TiB",
    posted(unlimited, {
      files: [{ ...photo, size: 5 * 1024 ** 4 + 1 }],
      type: "start",
    }),
  ],
  [
    "input the input schema refuses",
    posted(
      s3Handler({
        authorize: () => ({ key: () => "k", owner: "user-1" }),
        bucket,
        input: Schema.toStandardSchemaV1(
          Schema.Struct({ projectId: Schema.Number })
        ),
        name: "projects",
        secret,
      }),
      { files: [photo], input: { projectId: "42" }, type: "start" }
    ),
  ],
  [
    "authorize denies",
    posted(route({ authorize: () => ({ deny: "Please sign in" }) }), {
      files: [photo],
      type: "start",
    }),
  ],
  [
    "a grant that is not valid",
    posted(route(), { grant: "forged", operation: "putObject", type: "sign" }),
  ],
  [
    "a grant for another multipart upload",
    grantOf(route()).pipe(
      Effect.flatMap((grant) =>
        posted(route(), {
          grant,
          operation: "uploadPart",
          partNumber: 1,
          type: "sign",
          uploadId: "up-9",
        })
      )
    ),
  ],
  [
    "a part past the grant",
    s3Stub(new Response(null)).pipe(
      Effect.andThen(grantOf(route())),
      Effect.flatMap((grant) => posted(route(), { grant, type: "open" })),
      Effect.flatMap((response) => Effect.promise(() => response.json())),
      Effect.flatMap((opened) =>
        posted(route(), {
          grant: decodeOpened(opened).grant,
          operation: "uploadPart",
          partNumber: 9,
          type: "sign",
          uploadId: "up-1",
        })
      )
    ),
  ],
  [
    "one PUT over 5 GiB",
    grantOf(unlimited, { ...photo, size: 5 * 1024 ** 3 + 1 }).pipe(
      Effect.flatMap((grant) =>
        posted(unlimited, { grant, operation: "putObject", type: "sign" })
      )
    ),
  ],
  [
    "a complete at a route without onUploaded",
    grantOf(route()).pipe(
      Effect.flatMap((grant) => posted(route(), { grant, type: "complete" }))
    ),
  ],
  [
    "a complete S3 holds no object for",
    s3Stub(new Response(null, { status: 404 })).pipe(
      Effect.andThen(grantOf(confirming)),
      Effect.flatMap((grant) => posted(confirming, { grant, type: "complete" }))
    ),
  ],
  [
    "a complete S3 holds another object for",
    s3Stub(
      new Response(null, {
        headers: {
          "content-length": "11",
          "content-type": "image/png",
          etag: '"another"',
        },
      })
    ).pipe(
      Effect.andThen(grantOf(confirming)),
      Effect.flatMap((grant) => posted(confirming, { grant, type: "complete" }))
    ),
  ],
  [
    "a relativePath outside the folder",
    posted(route(), {
      files: [{ ...photo, relativePath: "/trip/me.png" }],
      type: "start",
    }),
  ],
  [
    "a name with a lone UTF-16 surrogate",
    posted(route(), {
      files: [{ ...photo, name: "\uD83D.png" }],
      type: "start",
    }),
  ],
  [
    "meta the meta schema refuses",
    posted(rated(), {
      files: [{ ...photo, meta: { rating: 4 } }],
      type: "start",
    }),
  ],
  [
    "meta over 4096 bytes of JSON",
    posted(rated(), {
      files: [{ ...photo, meta: { rating: "4".repeat(5000) } }],
      type: "start",
    }),
  ],
  [
    "authorize naming two files one key",
    posted(unlimited, {
      files: [
        { ...photo, relativePath: "trip/me.png" },
        { ...photo, relativePath: "home/me.png" },
      ],
      type: "start",
    }),
  ],
  [
    "a complete whose grant's meta the meta schema no longer takes",
    grantOf(rated(true), {
      ...photo,
      meta: { rating: "4" },
    }).pipe(
      Effect.flatMap((grant) => posted(redeployed, { grant, type: "complete" }))
    ),
  ],
] as const;

const replayed = (refusal: Response) =>
  Effect.gen(function* replay() {
    const body = yield* Effect.promise(() => refusal.text());

    yield* answering(
      () =>
        new Response(body, {
          headers: { "content-type": "application/json" },
          status: refusal.status,
        })
    );

    return yield* failing(s3Upload({ endpoint: app }), [
      new File(["x".repeat(10)], "me.png", { type: "image/png" }),
    ]);
  });

const routeRefusals = refusals.map(
  ([name, refusal]) =>
    [
      `s3Handler refused ${name}`,
      refusal.pipe(Effect.flatMap(replayed)),
    ] as const
);

const tusEndpoint = "https://tus.example.com/files/";

const tusCases = [
  [
    "tusUpload ran outside the browser",
    failing(tusUpload({ endpoint: tusEndpoint })),
  ],
  [
    "tusUpload headers named a header tus sets",
    failing(
      tusUpload({
        endpoint: tusEndpoint,
        headers: { "Content-Type": "application/json" },
      })
    ),
  ],
  [
    "tusUpload metadata held a key with a comma",
    failing(
      tusUpload({
        endpoint: tusEndpoint,
        metadata: () => ({ "department,region": "east" }),
      })
    ),
  ],
] as const;

const expectedCodes = [
  ["tusUpload ran outside the browser", "server"],
  ["tusUpload headers named a header tus sets", "server"],
  ["tusUpload metadata held a key with a comma", "server"],
  ["the endpoint never answered", "network"],
  ["nothing moved for the timeout", "timeout"],
  ["headers threw", "server"],
  ["fields answered no object", "server"],
  ["the url does not resolve", "server"],
  ["url threw", "server"],
  ["url answered an empty url", "server"],
  ["url answered no url", "server"],
  ["fields rejected", "server"],
  ["errorMessage threw", "forbidden"],
  ["the endpoint denied the upload", "forbidden"],
  ["the input getter threw", "server"],
  ["the transform threw", "transform"],
  ["S3 answered 403 AccessDenied", "forbidden"],
  ["S3 answered 400 EntityTooLarge", "too_large"],
  ["S3 answered 400 RequestTimeout", "timeout"],
  ["S3 answered 503 SlowDown", "server"],
  ["S3 answered 404 NoSuchUpload", "server"],
  ["S3 answered 400 InvalidArgument", "server"],
  ["S3 answered a 200 error document to complete", "server"],
  ["S3 created a multipart upload without an UploadId", "server"],
  ["S3 hid the ETag of a part", "server"],
  ["S3 never answered", "network"],
  ["sign answered a url with a user name", "server"],
  ["sign threw", "server"],
  ["sign denied the request", "forbidden"],
  ["key answered an empty key", "server"],
  ["key named two files one key", "bad_input"],
  ["multipart answered no boolean", "server"],
  ["the route answered 404 without a refusal", "server"],
  ["the route answered 503 without a refusal", "server"],
  ["the route answered an unreadable body", "server"],
  ["the route granted another number of files", "server"],
  ["the endpoint does not resolve", "server"],
  ["the route's headers rejected", "server"],
  ["meta held a value JSON cannot carry", "server"],
  ["s3Handler refused a body that is not JSON", "bad_input"],
  ["s3Handler refused a body over 16 MiB", "bad_input"],
  ["s3Handler refused a start without files", "bad_input"],
  ["s3Handler refused more files than maxFiles", "bad_input"],
  ["s3Handler refused a type accept leaves out", "invalid_type"],
  ["s3Handler refused a file over maxSize", "too_large"],
  ["s3Handler refused a file over 5 TiB", "too_large"],
  ["s3Handler refused input the input schema refuses", "bad_input"],
  ["s3Handler refused authorize denies", "forbidden"],
  ["s3Handler refused a grant that is not valid", "forbidden"],
  ["s3Handler refused a grant for another multipart upload", "forbidden"],
  ["s3Handler refused a part past the grant", "forbidden"],
  ["s3Handler refused one PUT over 5 GiB", "too_large"],
  ["s3Handler refused a complete at a route without onUploaded", "bad_input"],
  ["s3Handler refused a complete S3 holds no object for", "server"],
  ["s3Handler refused a complete S3 holds another object for", "server"],
  ["s3Handler refused a relativePath outside the folder", "bad_input"],
  ["s3Handler refused a name with a lone UTF-16 surrogate", "bad_input"],
  ["s3Handler refused meta the meta schema refuses", "bad_input"],
  ["s3Handler refused meta over 4096 bytes of JSON", "bad_input"],
  ["s3Handler refused authorize naming two files one key", "bad_input"],
  [
    "s3Handler refused a complete whose grant's meta the meta schema no longer takes",
    "forbidden",
  ],
] as const;

const codeOf = new Map<string, string>(expectedCodes);

describe("UploadError.message", () => {
  it.live.each([
    ...httpOwnCases,
    ...s3Cases,
    ...routeCases,
    ...routeRefusals,
    ...tusCases,
  ])("names no URL, status, option or code when %s", ([name, build]) =>
    Effect.gen(function* oneError() {
      const error = yield* build;

      expect([
        error?.code ?? "no error",
        error === null ? [] : leaksOf(error),
      ]).toStrictEqual([codeOf.get(name), []]);
    })
  );
});

const day = 24 * 60 * 60 * 1000;

const refusedVerifying = <R>(token: Effect.Effect<string, never, R>) =>
  token.pipe(
    Effect.flatMap((sealed) =>
      Effect.promise(() => route().verify(sealed, { owner: "user-1" })).pipe(
        Effect.exit
      )
    ),
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit.value
    )
  );

const verifyRefusals = [
  ["a missing token", refusedVerifying(Effect.succeed(""))],
  [
    "a token 24 hours old",
    fakeTime.pipe(
      Effect.andThen(grantOf(route())),
      Effect.tap(() => advance(day)),
      (token) => refusedVerifying(token),
      Effect.scoped
    ),
  ],
  [
    "a token S3 holds no object for",
    s3Stub(new Response(null, { status: 404 })).pipe(
      Effect.andThen(refusedVerifying(grantOf(route())))
    ),
  ],
  [
    "a token S3 holds another object for",
    s3Stub(
      new Response(null, {
        headers: {
          "content-length": "11",
          "content-type": "image/png",
          etag: '"another"',
        },
      })
    ).pipe(Effect.andThen(refusedVerifying(grantOf(route())))),
  ],
  [
    "a token S3 cannot be reached for",
    grantOf(route()).pipe(
      Effect.tap(() => unreachable),
      (token) => refusedVerifying(token)
    ),
  ],
] as const;

describe("verify's errors", () => {
  it.live(
    "name no URL, status, option, key or code in any error verify throws, and every detail says what happened",
    () =>
      Effect.gen(function* everyRefusal() {
        const seen: (readonly [string, unknown])[] = [];

        for (const [name, build] of verifyRefusals) {
          seen.push([name, yield* build]);
        }

        expect(
          seen.map(([name, error]) =>
            error instanceof Error &&
            Predicate.hasProperty(error, "detail") &&
            Predicate.isString(error.detail)
              ? [
                  name,
                  error instanceof UploadRefusedError ? error.code : error.name,
                  leaksOf(error),
                  error.message.includes("me.png"),
                  error.detail.length > 0,
                ]
              : [name, error]
          )
        ).toStrictEqual([
          ["a missing token", "forbidden", [], false, true],
          ["a token 24 hours old", "expired", [], false, true],
          ["a token S3 holds no object for", "not_found", [], false, true],
          ["a token S3 holds another object for", "conflict", [], false, true],
          ["a token S3 cannot be reached for", "S3Failure", [], false, true],
        ]);
      })
  );
});

const refusedRemoving = (reply: Effect.Effect<void>) =>
  reply.pipe(
    Effect.andThen(
      Effect.promise(() => bucket.remove("avatars/user-1/me.png")).pipe(
        Effect.exit
      )
    ),
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit.value
    )
  );

describe("remove's errors", () => {
  it.live.each([
    [
      "S3 refuses the key",
      answering(
        () =>
          new Response("<Error><Code>AccessDenied</Code></Error>", {
            status: 403,
          })
      ),
    ],
    ["S3 cannot be reached", unreachable],
  ] as const)(
    "name no URL, status, option, key or code when %s, and the detail says what happened",
    ([, reply]) =>
      Effect.gen(function* removeRefused() {
        const error = yield* refusedRemoving(reply);

        expect(
          error instanceof Error &&
            Predicate.hasProperty(error, "detail") &&
            Predicate.isString(error.detail)
            ? [
                error.name,
                leaksOf(error),
                error.message.includes("me.png"),
                error.detail.includes("avatars/user-1/me.png"),
              ]
            : error
        ).toStrictEqual(["S3Failure", [], false, true]);
      })
  );
});
