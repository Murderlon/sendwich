import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { s3Upload } from "sendwich/client";
import { s3Handler } from "sendwich/server";
import { afterEach, vi } from "vitest";

import { advance, fakeTime, poll, run, textFile, until } from "./fixtures.js";
import {
  app,
  confirmingRoute,
  routeFor,
  routeLog,
  routeOptions,
  routeRequests,
  s3Answer,
  s3Log,
  s3Requests,
  serve,
  storedAs,
  storing,
  typeOf,
} from "./route-fixtures.js";

const captionedRoute = s3Handler({
  ...routeOptions<{ readonly caption: string; readonly rating: number }>(
    () => ({
      key: (file) => `albums/user-1/${file.relativePath ?? file.name}`,
      owner: "user-1",
    })
  ),
  meta: Schema.toStandardSchemaV1(
    Schema.Struct({ caption: Schema.String, rating: Schema.NumberFromString })
  ),
  onUploaded: ({ meta, object }) => ({
    caption: meta.caption,
    key: object.key,
  }),
});

const serverMessage = "The upload did not go through. Try again later.";

const unretriedMessage = "This file could not be uploaded.";

const refusedMessage = "The upload was refused. Check the file and try again.";

const refusingFirstComplete = (
  route: (request: Request) => Promise<Response>,
  refusal: Response
) => {
  let refused = false;

  return (request: Request) =>
    request
      .clone()
      .text()
      .then((body) => {
        if (refused || !body.includes('"complete"')) {
          return route(request);
        }

        refused = true;

        return refusal;
      });
};

const grantExpired = {
  code: "forbidden",
  detail: "The upload grant expired. Retry the file to start the upload again.",
  message: "The upload was not allowed. Try again.",
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("s3Upload with endpoint", () => {
  it.effect(
    "starts the batch once at the route, then signs and PUTs each file at the key authorize named, and answers a token verify takes without a complete message to a route without onUploaded",
    () =>
      Effect.gen(function* uploadThroughRoute() {
        const route = routeFor(() => ({
          key: (file) => `avatars/user-1/${file.name}`,
          owner: "user-1",
        }));

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain"), textFile("b.txt", "text/plain")]
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(
          outcome.completed.map(({ name, result }) => [name, result.key])
        ).toStrictEqual([
          ["a.txt", "avatars/user-1/a.txt"],
          ["b.txt", "avatars/user-1/b.txt"],
        ]);
        expect(routeLog(seen)).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["sign", "putObject"],
        ]);
        expect(s3Log(seen)).toStrictEqual(["PUT", "PUT"]);
        expect(
          yield* Effect.promise(() =>
            Promise.all(
              outcome.completed.flatMap(({ result }) =>
                result.token === null
                  ? []
                  : [route.verify(result.token, { owner: "user-1" })]
              )
            )
          )
        ).toStrictEqual([
          {
            etag: '"stored"',
            key: "avatars/user-1/a.txt",
            meta: undefined,
            name: "a.txt",
            size: 4,
            type: "text/plain",
          },
          {
            etag: '"stored"',
            key: "avatars/user-1/b.txt",
            meta: undefined,
            name: "b.txt",
            size: 4,
            type: "text/plain",
          },
        ]);
      })
  );

  it.live(
    "retries a start request the route answered 503, after the backoff, under the attempts every request has",
    () =>
      Effect.gen(function* retriedStart() {
        yield* fakeTime;

        const route = routeFor(() => ({
          key: () => "notes/a.txt",
          owner: "user-1",
        }));

        let busy = 1;

        const seen = serve((request) =>
          request
            .clone()
            .text()
            .then((body) => {
              if (body.includes('"start"') && busy > 0) {
                busy -= 1;

                return new Response("busy", { status: 503 });
              }

              return route(request);
            })
        );

        const done = yield* Effect.forkChild(
          run(s3Upload({ endpoint: app }).upload, [
            textFile("a.txt", "text/plain"),
          ])
        );

        yield* poll(() => seen.length === 1);
        yield* advance(999);
        const backingOff = routeLog(seen);

        yield* advance(1);

        const outcome = yield* Fiber.join(done);

        expect([
          backingOff,
          outcome.completed.map(({ name }) => name),
          routeLog(seen),
        ]).toStrictEqual([
          [["start", ""]],
          ["a.txt"],
          [
            ["start", ""],
            ["start", ""],
            ["sign", "putObject"],
          ],
        ]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "sends one start request when retry.attempts is 1, and fails each file with the attempt it made",
    () =>
      Effect.gen(function* unretriedStart() {
        const seen = serve(() =>
          Promise.resolve(new Response("busy", { status: 503 }))
        );

        const outcome = yield* run(
          s3Upload({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain")],
          { retry: { attempts: 1 } }
        );

        expect([
          outcome.failed.map(({ attempts, error, name }) => [
            name,
            attempts,
            error.code,
            error.retryable,
          ]),
          routeLog(seen),
        ]).toStrictEqual([[["a.txt", 1, "server", true]], [["start", ""]]]);
      })
  );

  it.live(
    "fails forbidden when the route refuses the grant, and starts over with a new grant on retry",
    () =>
      Effect.gen(function* refusedGrant() {
        const route = routeFor(() => ({
          key: () => "notes/a.txt",
          owner: "user-1",
        }));

        let refusals = 1;

        const seen = serve((request) =>
          request
            .clone()
            .text()
            .then((body) => {
              if (body.includes('"sign"') && refusals > 0) {
                refusals -= 1;

                return Response.json(grantExpired, { status: 403 });
              }

              return route(request);
            })
        );

        const uploader = s3Upload({ endpoint: app }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        expect(
          first.failed.map(({ error }) => [error.message, error.detail])
        ).toStrictEqual([[grantExpired.message, grantExpired.detail]]);

        uploader.retry(first.failed[0]?.id);

        yield* until(uploader, ({ status }) => status === "success");
        expect(
          uploader.getSnapshot().files.map(({ status }) => status)
        ).toStrictEqual(["complete"]);
        expect(routeLog(seen)).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["start", ""],
          ["sign", "putObject"],
        ]);
      }).pipe(Effect.scoped)
  );

  it.effect.each([
    {
      hook: "returns data",
      result: { avatar: "user-1:avatars/user-1/a.txt" },
      route: confirmingRoute,
    },
    {
      hook: "returns nothing",
      result: undefined,
      route: s3Handler({
        ...routeOptions(() => ({
          key: (file) => `avatars/user-1/${file.name}`,
          owner: "user-1",
        })),
        onUploaded: (): Promise<void> => Promise.resolve(),
      }),
    },
  ])(
    "confirms the stored file at a route whose onUploaded $hook, and resolves to what the hook returned",
    ({ result, route }) =>
      Effect.gen(function* confirmed() {
        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(s3Upload({ endpoint: app }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.failed).toStrictEqual([]);
        expect(outcome.completed.map((file) => file.result)).toStrictEqual([
          result,
        ]);
        expect(routeLog(seen)).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["complete", ""],
        ]);
        expect(s3Log(seen)).toStrictEqual(["PUT", "HEAD"]);
      })
  );

  it.live.each([
    {
      attempts: 1,
      complete: new Response("busy", { status: 503 }),
      failed: [
        {
          code: "server",
          detail: `The s3Handler route ${app} answered 503. Try again later.`,
          message: serverMessage,
          retryable: true,
        },
      ],
      firstHead: 200,
      route: [
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
        ["complete", ""],
      ],
      s3: ["PUT", "HEAD"],
      when: "complete answers 503, and retry sends only the complete message",
    },
    {
      attempts: 3,
      complete: Response.json(grantExpired, { status: 403 }),
      failed: [
        {
          code: "forbidden",
          data: grantExpired,
          detail: grantExpired.detail,
          message: grantExpired.message,
          retryable: false,
        },
      ],
      firstHead: 200,
      route: [
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
      ],
      s3: ["PUT", "PUT", "HEAD"],
      when: "complete answers 403, and retry forgets the grant and starts the file over",
    },
    {
      attempts: 2,
      complete: null,
      failed: [],
      firstHead: 404,
      route: [
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
      ],
      s3: ["PUT", "HEAD", "PUT", "HEAD"],
      when: "complete finds no object at S3, and the file starts over on its own",
    },
  ])(
    "completes the file when $when",
    ({
      attempts,
      complete,
      failed,
      firstHead,
      route: routeCalls,
      s3: s3Calls,
    }) =>
      Effect.gen(function* refusedComplete() {
        let heads = 0;

        const seen = serve(
          complete === null
            ? confirmingRoute
            : refusingFirstComplete(confirmingRoute, complete),
          (request, url) => {
            if (request.method !== "HEAD") {
              return s3Answer(request, url);
            }

            heads += 1;

            return heads === 1 && firstHead === 404
              ? new Response(null, { status: 404 })
              : storedAs(seen, url);
          }
        );

        const uploader = s3Upload<typeof confirmingRoute>({
          endpoint: app,
        }).uploader({ retry: { attempts } });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        expect(first.failed.map(({ error }) => error)).toStrictEqual(failed);

        uploader.retry(first.failed[0]?.id);

        const done = yield* until(
          uploader,
          ({ status }) => status !== "uploading"
        );

        expect(
          done.files.map((file) =>
            file.status === "complete" ? file.result : file.status
          )
        ).toStrictEqual([{ avatar: "user-1:avatars/user-1/a.txt" }]);
        expect(routeLog(seen)).toStrictEqual(routeCalls);
        expect(s3Log(seen)).toStrictEqual(s3Calls);
      }).pipe(Effect.scoped)
  );
});

describe("s3Upload with endpoint, authenticated", () => {
  it.effect(
    "sends the headers record and credentials to the route on start, open, sign and complete, and never to S3",
    () =>
      Effect.gen(function* authenticated() {
        const route = confirmingRoute;

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({
            credentials: "include",
            endpoint: app,
            headers: { authorization: "Bearer t0ken" },
            multipart: true,
          }).upload,
          [textFile("notes.txt", "text/plain", 5 * 1024 * 1024 + 1)]
        );

        const routed = {
          authorization: "Bearer t0ken",
          "content-type": "application/json",
        };

        expect(outcome.failed).toStrictEqual([]);
        expect(
          routeRequests(seen).map((request) => [
            typeOf(request),
            request.credentials,
            request.headers,
          ])
        ).toStrictEqual(
          ["start", "open", "sign", "sign", "sign", "complete"].map((type) => [
            type,
            "include",
            routed,
          ])
        );
        expect([
          s3Requests(seen).some(({ headers }) => "authorization" in headers),
          s3Requests(seen).flatMap(({ credentials, method }) =>
            method === "PUT" ? [credentials] : []
          ),
        ]).toStrictEqual([false, ["same-origin", "same-origin"]]);
      })
  );

  it.effect(
    "runs a headers function before each route request with a live signal, and sends what it answered that time",
    () =>
      Effect.gen(function* freshHeaders() {
        const route = confirmingRoute;
        const aborted: boolean[] = [];

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({
            endpoint: app,
            headers: ({ signal }) => {
              aborted.push(signal.aborted);

              return Promise.resolve({ "x-csrf": `token-${aborted.length}` });
            },
          }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(
          routeRequests(seen).map((request) => [
            typeOf(request),
            request.credentials,
            request.headers,
          ])
        ).toStrictEqual(
          ["start", "sign", "complete"].map((type, index) => [
            type,
            "same-origin",
            {
              "content-type": "application/json",
              "x-csrf": `token-${index + 1}`,
            },
          ])
        );
        expect([
          aborted,
          s3Requests(seen).some(({ headers }) => "x-csrf" in headers),
        ]).toStrictEqual([[false, false, false], false]);
      })
  );

  it.effect.each([
    {
      detail:
        "sendwich/client could not build the route's request headers from the headers option of s3Upload: it did not return an object of string values. Return an object of header names to string values.",
      headers: () => Promise.resolve({ authorization: 42 }),
      name: "a value that is not a record of strings",
    },
    {
      detail:
        "sendwich/client could not build the route's request headers from the headers option of s3Upload: the session expired. Return an object of header names to string values.",
      headers: () => Promise.reject(new Error("the session expired")),
      name: "a rejection",
    },
    {
      detail:
        "sendwich/client could not build the route's request headers from the headers option of s3Upload: a header name or value is not valid in an HTTP request. Return an object of header names to string values.",
      headers: { "bad header": "x" },
      name: "a header name HTTP refuses",
    },
  ])(
    "fails the batch without a request when headers gives $name",
    ({ detail, headers }) =>
      Effect.gen(function* badHeaders() {
        const seen = serve(confirmingRoute);

        const outcome = yield* run(
          // @ts-expect-error -- the test passes headers a JavaScript caller could, which the types reject.
          s3Upload({ endpoint: app, headers }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect([outcome.failed.map(({ error }) => error), seen]).toStrictEqual([
          [
            {
              code: "server",
              detail,
              message: unretriedMessage,
              retryable: false,
            },
          ],
          [],
        ]);
      })
  );
});

describe("s3Upload with endpoint, paths and meta", () => {
  it.effect(
    "fails the batch without asking the route, naming only the file whose meta holds a value JSON cannot carry",
    () =>
      Effect.gen(function* unsendableMeta() {
        const route = routeFor(() => ({
          key: (file) => file.name,
          owner: "user-1",
        }));

        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [
            textFile("b.txt", "text/plain"),
            {
              file: textFile("a.txt", "text/plain"),
              relativePath: "trip/a.txt",
            },
          ],
          // @ts-expect-error -- the test sends meta JSON cannot carry to a route without a meta schema, as a JavaScript caller could, which the types reject.
          { meta: (file) => ({ count: file.name === "a.txt" ? 1n : 1 }) }
        );

        const error = {
          code: "server",
          detail:
            "sendwich/client could not send the meta of trip/a.txt to the s3Handler route as JSON: Do not know how to serialize a BigInt. Set meta to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.",
          message: unretriedMessage,
          retryable: false,
        };

        expect([
          outcome.failed.map((file) => [file.name, file.error]),
          seen,
        ]).toStrictEqual([
          [
            ["b.txt", error],
            ["a.txt", error],
          ],
          [],
        ]);
      })
  );

  it.effect(
    "fails each file with the issues of a meta refusal in data, and a message that does not blame the file",
    () =>
      Effect.gen(function* refusedMeta() {
        const route = captionedRoute;
        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain"), textFile("b.txt", "text/plain")],
          {
            // @ts-expect-error -- the test leaves out a caption the meta type requires, as a JavaScript caller could, so the route refuses it.
            meta: (file) => ({
              ...(file.name === "b.txt" && { caption: "about b" }),
              rating: "4",
            }),
            retry: { attempts: 1 },
          }
        );

        expect([
          outcome.failed.map(({ error, name }) => [
            name,
            error.code,
            error.message,
            "data" in error ? error.data : null,
          ]),
          s3Log(seen),
        ]).toStrictEqual([
          ["a.txt", "b.txt"].map((name) => [
            name,
            "bad_input",
            "Some details for this upload are missing or not valid.",
            {
              code: "bad_input",
              detail:
                "The meta of a.txt is not valid: caption: Missing key. Set meta that matches the meta schema of this route.",
              issues: [
                { file: "a.txt", message: "Missing key", path: ["caption"] },
              ],
              message: "Some details for this upload are missing or not valid.",
            },
          ]),
          [],
        ]);
      })
  );

  it.effect(
    "sends each file's relativePath and meta to the route, which keys the file by its folder and hands the meta to onUploaded",
    () =>
      Effect.gen(function* pathsAndMeta() {
        const route = captionedRoute;

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [
            {
              file: textFile("a.txt", "text/plain"),
              relativePath: "trip/day-1/a.txt",
            },
            textFile("b.txt", "text/plain"),
          ],
          {
            meta: (file) => ({ caption: `about ${file.name}`, rating: "4" }),
          }
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { caption: "about a.txt", key: "albums/user-1/trip/day-1/a.txt" },
          { caption: "about b.txt", key: "albums/user-1/b.txt" },
        ]);
      })
  );

  it.effect(
    "fails the batch as bad_input when the route's key function names two files one key, and sends nothing to S3",
    () =>
      Effect.gen(function* duplicateKeys() {
        const route = routeFor(() => ({
          key: (file) => `avatars/user-1/${file.name}`,
          owner: "user-1",
        }));

        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [
            { file: textFile("a.txt", "text/plain"), relativePath: "x/a.txt" },
            { file: textFile("a.txt", "text/plain"), relativePath: "y/a.txt" },
          ]
        );

        const [refused] = outcome.failed;
        const detail = refused?.error.detail;

        expect([
          refused?.error,
          outcome.failed.length,
          outcome.completed,
          s3Log(seen),
        ]).toStrictEqual([
          {
            code: "bad_input",
            data: { code: "bad_input", detail, message: refusedMessage },
            detail,
            message: refusedMessage,
            retryable: false,
          },
          2,
          [],
          [],
        ]);
      })
  );
});
