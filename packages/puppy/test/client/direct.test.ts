import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { absurd, constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { TestClock } from "effect/testing";

import type { Json } from "#protocol";

import type { UploadFailure } from "../../src/client/failure.js";
import { networkFailure } from "../../src/client/failure.js";
import { defaultMessages } from "../../src/client/lifecycle.js";
import type { JsonMeta } from "../../src/client/requests.js";
import { puppyStrategy } from "../../src/client/requests.js";
import { openUploader } from "../../src/client/store.js";
import type {
  Credentials,
  Reply,
  TransportPort,
} from "../../src/client/transport.js";
import type { UploadResult } from "../../src/client/types.js";
import { endpoint, pngFile } from "./fixtures.js";

interface Call {
  readonly kind: "get" | "authorize" | "complete" | "put";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly credentials: Credentials | null;
  readonly stream: boolean | null;
  readonly body: File | FormData | string | null;
}

type Answer = Effect.Effect<Reply, UploadFailure>;

const bucketUrl = "https://bucket.test/avatars/server-1.png?sig=abc";

const presigned = {
  "content-type": "image/png",
  "if-none-match": "*",
  "x-amz-meta-puppy-upload-id": "server-1",
};

const reply = (status: number, body: Json = null): Answer =>
  Effect.succeed({
    headers: new Headers(),
    status,
    text: body === null ? "" : JSON.stringify(body),
  });

const completed = reply(200, {
  id: "server-1",
  key: "avatars/server-1.png",
  ref: "ref.sig",
  result: { stored: true },
  url: "https://cdn.test/avatars/server-1.png",
});

const config = {
  avatar: {
    accept: [{ maxSize: 10_000, pattern: "image/png" }],
    inputRequired: false,
    maxFiles: 1,
  },
};

const grantTo = (url: string) => ({
  files: [
    {
      id: "server-1",
      target: {
        headers: presigned,
        kind: "direct",
        method: "PUT",
        url,
      },
      token: "token-1",
    },
  ],
});

const kindOf = (request: Request): Exclude<Call["kind"], "put"> => {
  if (request.method === "GET") {
    return "get";
  }

  return new URL(request.url).searchParams.get("action") === "complete"
    ? "complete"
    : "authorize";
};

const scripted = (script: {
  readonly puts: readonly Answer[];
  readonly completes: readonly Answer[];
  readonly target?: string;
}) => {
  const calls: Call[] = [];
  const puts = [...script.puts];
  const completes = [...script.completes];

  const next = (queue: Answer[], kind: Call["kind"]) =>
    Effect.suspend(
      () => queue.shift() ?? Effect.die(`no scripted answer for ${kind}`)
    );

  const transport: TransportPort = {
    send: (request) =>
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the request body's Promise to Effect
        () => request.text()
      ).pipe(
        Effect.flatMap((body): Answer => {
          const kind = kindOf(request);

          calls.push({
            body,
            credentials: null,
            headers: Object.fromEntries(request.headers),
            kind,
            stream: null,
            url: request.url,
          });

          switch (kind) {
            case "get": {
              return reply(200, config);
            }

            case "authorize": {
              return reply(200, grantTo(script.target ?? bucketUrl));
            }

            case "complete": {
              return next(completes, kind);
            }

            default: {
              return absurd(kind);
            }
          }
        })
      ),
    upload: ({ body, credentials, headers, stream, url }) => {
      calls.push({
        body,
        credentials,
        headers,
        kind: "put",
        stream,
        url: url.href,
      });

      return next(puts, "put");
    },
  };

  return { calls, transport };
};

const open = (transport: TransportPort) =>
  openUploader<Json, JsonMeta, Json | undefined, "verified">({
    attempts: 3,
    autoUpload: false,
    concurrency: 1,
    ids: Ref.makeUnsafe(0),
    input: constUndefined,
    messages: defaultMessages,
    metaOf: () => ({}),
    strategy: puppyStrategy({
      attempts: 3,
      cache: Ref.makeUnsafe(Option.none()),
      config: undefined,
      headers: { "x-app": "1" },
      route: "avatar",
      transport,
      url: endpoint,
    }),
    transforms: [],
  });

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

const backoff = TestClock.adjust("4 seconds").pipe(Effect.andThen(settle));

const uploadOne = (
  transport: TransportPort,
  file: File,
  retries: number
): Effect.Effect<UploadResult<Json, JsonMeta>> =>
  Effect.gen(function* uploadFile() {
    const uploader = yield* open(transport);

    uploader.add([file]);

    const done = yield* Effect.forkChild(
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands upload()'s Promise to Effect
        () => uploader.upload()
      )
    );

    for (let round = 0; round < retries; round += 1) {
      yield* settle;
      yield* backoff;
    }

    const result = yield* Fiber.join(done);

    uploader.destroy();

    return result;
  });

const kinds = (calls: readonly Call[]) => calls.map(({ kind }) => kind);

describe("direct upload plan", () => {
  it.effect(
    "PUTs the file to the bucket with exactly the presigned headers and no token, then POSTs complete with the token",
    () =>
      Effect.gen(function* directPath() {
        const file = pngFile("a.png");

        const { calls, transport } = scripted({
          completes: [completed],
          puts: [reply(200)],
        });

        const result = yield* uploadOne(transport, file, 0);

        expect(kinds(calls)).toEqual(["get", "authorize", "put", "complete"]);
        expect(calls[2]).toStrictEqual({
          body: file,
          credentials: "omit",
          headers: presigned,
          kind: "put",
          stream: false,
          url: bucketUrl,
        });
        expect(calls[3]).toMatchObject({
          body: "",
          headers: {
            origin: "http://localhost",
            "x-app": "1",
            "x-puppy-token": "token-1",
          },
          url: `${endpoint}?route=avatar&action=complete`,
        });
        expect(
          result.completed.map((done) => [
            done.status,
            done.key,
            done.ref,
            done.url,
            done.result,
          ])
        ).toEqual([
          [
            "complete",
            "avatars/server-1.png",
            "ref.sig",
            "https://cdn.test/avatars/server-1.png",
            { stored: true },
          ],
        ]);
      })
  );

  it.effect.each([201, 204, 412])(
    "treats a %i from the bucket as stored and completes",
    (status) =>
      Effect.gen(function* bucketAccepted() {
        const { calls, transport } = scripted({
          completes: [completed],
          puts: [reply(status)],
        });

        const result = yield* uploadOne(transport, pngFile("a.png"), 0);

        expect(kinds(calls)).toEqual(["get", "authorize", "put", "complete"]);
        expect(result.completed.map((done) => done.status)).toEqual([
          "complete",
        ]);
      })
  );

  it.effect(
    "retries a PUT the bucket answers 409, then completes when the retry finds the object stored",
    () =>
      Effect.gen(function* conflictThenStored() {
        const { calls, transport } = scripted({
          completes: [completed],
          puts: [reply(409), reply(412)],
        });

        const result = yield* uploadOne(transport, pngFile("a.png"), 1);

        expect(kinds(calls)).toEqual([
          "get",
          "authorize",
          "put",
          "put",
          "complete",
        ]);
        expect(result.completed.map((done) => done.status)).toEqual([
          "complete",
        ]);
      })
  );

  it.effect("names an unreadable direct target without its signed query", () =>
    Effect.gen(function* unreadableTarget() {
      const { calls, transport } = scripted({
        completes: [],
        puts: [],
        target: "https://[bucket/avatars/server-1.png?sig=abc#part",
      });

      const result = yield* uploadOne(transport, pngFile("a.png"), 0);

      expect(kinds(calls).filter((kind) => kind === "put")).toEqual([]);
      expect(result.error?.message).toBe(
        'The upload endpoint authorized an upload target puppy cannot read: "https://[bucket/avatars/server-1.png". Check that the url points at the puppy router.'
      );
    })
  );

  it.effect("retries only the complete POST after its reply is lost", () =>
    Effect.gen(function* lostReply() {
      const { calls, transport } = scripted({
        completes: [Effect.fail(networkFailure), completed],
        puts: [reply(200)],
      });

      const result = yield* uploadOne(transport, pngFile("a.png"), 1);

      expect(kinds(calls)).toEqual([
        "get",
        "authorize",
        "put",
        "complete",
        "complete",
      ]);
      expect(result.completed.map((done) => done.status)).toEqual(["complete"]);
    })
  );

  it.effect("redoes the PUT when the bucket answers 503, then completes", () =>
    Effect.gen(function* bucketRetry() {
      const { calls, transport } = scripted({
        completes: [completed],
        puts: [reply(503), reply(200)],
      });

      const result = yield* uploadOne(transport, pngFile("a.png"), 1);

      expect(kinds(calls)).toEqual([
        "get",
        "authorize",
        "put",
        "put",
        "complete",
      ]);
      expect(result.completed.map((done) => done.status)).toEqual(["complete"]);
    })
  );

  it.effect.each([
    [
      403,
      "server",
      1,
      "The bucket at https://bucket.test/avatars/server-1.png refused the upload (status 403). The presigned URL expired, or the PUT's headers differ from the ones the storage's presign signed. Retry the file to get a fresh URL, and check that presign returns every header it signs.",
    ],
    [
      413,
      "too_large",
      1,
      "The bucket at https://bucket.test/avatars/server-1.png refused the file as too large (status 413). Lower the route's maxSize to what the bucket accepts.",
    ],
    ...[408, 409, 429, 503].map(
      (status) =>
        [
          status,
          "server",
          3,
          `The bucket at https://bucket.test/avatars/server-1.png answered ${status}. Try again later.`,
        ] as const
    ),
    [
      400,
      "server",
      1,
      "The bucket at https://bucket.test/avatars/server-1.png answered 400. Check that the storage's presign signs exactly the headers it returns.",
    ],
  ] as const)(
    "fails with %s as %s after %i attempts and never POSTs complete",
    ([status, code, attempts, message]) =>
      Effect.gen(function* bucketRefusal() {
        const { calls, transport } = scripted({
          completes: [],
          puts: [reply(status), reply(status), reply(status)],
        });

        const result = yield* uploadOne(transport, pngFile("a.png"), 2);

        expect(kinds(calls).filter((kind) => kind === "complete")).toEqual([]);
        expect(
          result.failed.map((failed) => [
            failed.attempts,
            failed.error.code,
            failed.error.retryable,
            failed.error.message,
          ])
        ).toEqual([[attempts, code, attempts > 1, message]]);
      })
  );

  it.effect(
    "names the bucket's CORS rules when the bucket PUT fails on the network",
    () =>
      Effect.gen(function* bucketUnreachable() {
        const { calls, transport } = scripted({
          completes: [],
          puts: [
            Effect.fail(networkFailure),
            Effect.fail(networkFailure),
            Effect.fail(networkFailure),
          ],
        });

        const result = yield* uploadOne(transport, pngFile("a.png"), 2);

        expect(kinds(calls)).toEqual(["get", "authorize", "put", "put", "put"]);
        expect(result.failed.map((failed) => failed.error)).toEqual([
          {
            code: "network",
            message:
              "The bucket at https://bucket.test/avatars/server-1.png could not be reached. Check the connection, and check that the bucket's CORS rules allow a PUT from this origin with the presigned headers.",
            retryable: true,
          },
        ]);
      })
  );
});
