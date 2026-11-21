import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { s3Upload } from "puppy/client";
import type { Authorization, VerifiedUpload } from "puppy/server";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run, textFile, until } from "./fixtures.js";

const app = "https://app.example.com/api/uploads";

const bucket = "https://photos.s3.us-east-1.amazonaws.com";

interface Seen {
  readonly credentials: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: string;
  readonly place: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: string;
}

const routeOptions = (authorize: () => Authorization) => ({
  authorize,
  bucket: {
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
    endpoint: bucket,
    region: "us-east-1",
  },
  maxSize: "20MiB" as const,
  name: "avatars",
  secret: "a test secret that is at least 32 bytes long",
});

const routeFor = (authorize: () => Authorization) =>
  s3Handler(routeOptions(authorize));

const confirmingRoute = (saved: VerifiedUpload[]) =>
  s3Handler({
    ...routeOptions(() => ({
      key: (file) => `avatars/user-1/${file.name}`,
      owner: "user-1",
    })),
    onUploaded: ({ object, owner }) => {
      saved.push(object);

      return { avatar: `${owner}:${object.key}` };
    },
  });

const s3Answer = (request: Request, url: URL) => {
  if (url.searchParams.has("uploads")) {
    return new Response(
      "<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>"
    );
  }

  if (request.method === "POST") {
    return new Response(
      "<CompleteMultipartUploadResult><Key>k</Key></CompleteMultipartUploadResult>"
    );
  }

  return new Response(null, {
    headers: { etag: `"${url.searchParams.get("partNumber") ?? "whole"}"` },
    status: request.method === "DELETE" ? 204 : 200,
  });
};

const serve = (
  route: (request: Request) => Promise<Response>,
  s3: (request: Request, url: URL) => Response = s3Answer
) => {
  const seen: Seen[] = [];

  vi.stubGlobal("fetch", (input: Request | URL, init?: RequestInit) => {
    const request = new Request(input, init);

    return request
      .clone()
      .text()
      .then((body) => {
        const url = new URL(request.url);

        seen.push({
          body,
          credentials: request.credentials,
          headers: Object.fromEntries(request.headers),
          method: request.method,
          place: `${url.origin}${url.pathname}`,
          query: Object.fromEntries(
            [...url.searchParams].filter(
              ([name]) =>
                !name.startsWith("X-Amz-") || name === "X-Amz-SignedHeaders"
            )
          ),
        });

        return url.origin === new URL(app).origin
          ? route(request)
          : s3(request, url);
      });
  });

  return seen;
};

const storedAs = (seen: readonly Seen[], url: URL) => {
  const parts = new Map(
    seen.flatMap(({ body, method, place, query }) =>
      method === "PUT" && place === `${url.origin}${url.pathname}`
        ? [[query.partNumber ?? "whole", body.length] as const]
        : []
    )
  );

  return new Response(null, {
    headers: {
      "content-length": String(
        [...parts.values()].reduce((total, length) => total + length, 0)
      ),
      "content-type": "text/plain",
    },
  });
};

const storing = (seen: readonly Seen[]) => (request: Request, url: URL) =>
  request.method === "HEAD" ? storedAs(seen, url) : s3Answer(request, url);

const typeOf = ({ body }: Seen) =>
  body.startsWith("{")
    ? (/"type":"(?<type>\w+)"/u.exec(body)?.groups?.type ?? "")
    : "";

const operationOf = ({ body }: Seen) =>
  /"operation":"(?<operation>\w+)"/u.exec(body)?.groups?.operation ?? "";

const routeLog = (seen: readonly Seen[]) =>
  seen.flatMap((request) =>
    request.place === app ? [[typeOf(request), operationOf(request)]] : []
  );

const s3Log = (seen: readonly Seen[]) =>
  seen.flatMap(({ method, place, query }) =>
    place === app
      ? []
      : [
          [
            method,
            ...Object.keys(query).filter(
              (name) => name !== "X-Amz-SignedHeaders"
            ),
          ].join(" "),
        ]
  );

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("s3Upload with endpoint", () => {
  it.effect(
    "starts the batch once at the route, then PUTs each file at the key authorize named with its signed length and type, and answers a token verify takes without a complete message to a route without onUploaded",
    () =>
      Effect.gen(function* uploadThroughRoute() {
        const route = routeFor(() => ({
          key: (file) => `avatars/user-1/${file.name}`,
          owner: "user-1",
        }));

        const seen = serve(route, (request, url) =>
          request.method === "HEAD"
            ? storedAs(seen, url)
            : s3Answer(request, url)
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
        expect(
          seen
            .filter((request) => request.place === app)
            .map((request) => [typeOf(request), operationOf(request)])
        ).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["sign", "putObject"],
        ]);
        expect(
          seen
            .filter((request) => request.place !== app)
            .toSorted((left, right) => left.place.localeCompare(right.place))
            .map(({ method, place, query }) => [method, place, query])
        ).toStrictEqual([
          [
            "PUT",
            `${bucket}/avatars/user-1/a.txt`,
            { "X-Amz-SignedHeaders": "content-length;content-type;host" },
          ],
          [
            "PUT",
            `${bucket}/avatars/user-1/b.txt`,
            { "X-Amz-SignedHeaders": "content-length;content-type;host" },
          ],
        ]);
        expect(
          yield* Effect.promise(() =>
            Promise.all(
              outcome.completed.map(({ result }) =>
                route.verify(result.token, { owner: "user-1" })
              )
            )
          )
        ).toStrictEqual([
          { key: "avatars/user-1/a.txt", size: 4, type: "text/plain" },
          { key: "avatars/user-1/b.txt", size: 4, type: "text/plain" },
        ]);
      })
  );

  it.effect(
    "settles with forbidden and the route's message when authorize denies, and sends nothing to S3",
    () =>
      Effect.gen(function* denied() {
        const seen = serve(routeFor(() => ({ deny: "Please sign in" })));

        const outcome = yield* run(s3Upload({ endpoint: app }).upload, [
          textFile("a.txt", "text/plain"),
        ]);

        expect(outcome.error).toStrictEqual({
          code: "forbidden",
          data: { code: "forbidden", message: "Please sign in" },
          message: "Please sign in",
          retryable: false,
        });
        expect(outcome.completed).toStrictEqual([]);
        expect(seen.map(({ place }) => place)).toStrictEqual([app]);
      })
  );

  it.effect(
    "fails the batch without asking the route when a file's meta holds a value JSON cannot carry",
    () =>
      Effect.gen(function* unsendableMeta() {
        const route = routeFor(() => ({
          key: (file) => file.name,
          owner: "user-1",
        }));

        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<typeof route, { readonly count: bigint }>({ endpoint: app })
            .upload,
          [
            {
              file: textFile("a.txt", "text/plain"),
              relativePath: "trip/a.txt",
            },
          ],
          { meta: () => ({ count: 1n }) }
        );

        expect([outcome.error, seen]).toStrictEqual([
          {
            code: "server",
            message:
              "puppy/client could not send the meta of trip/a.txt to the s3Handler route as JSON: Do not know how to serialize a BigInt. Set meta to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.",
            retryable: false,
          },
          [],
        ]);
      })
  );

  it.effect(
    "fails the batch without asking the route, naming the file, when a file's meta turns into a value JSON cannot carry only inside the request",
    () =>
      Effect.gen(function* unsendableInRequest() {
        const route = routeFor(() => ({
          key: (file) => file.name,
          owner: "user-1",
        }));

        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<
            typeof route,
            {
              readonly caption?: string;
              readonly toJSON?: (
                key: string
              ) => bigint | { readonly caption: string };
            }
          >({ endpoint: app }).upload,
          [
            textFile("a.txt", "text/plain"),
            {
              file: textFile("b.txt", "text/plain"),
              relativePath: "trip/b.txt",
            },
          ],
          {
            meta: (file) =>
              file.name === "a.txt"
                ? { caption: "fine" }
                : {
                    toJSON: (key) =>
                      key === "meta" ? 1n : { caption: "fine alone" },
                  },
          }
        );

        expect([outcome.error, outcome.failed, seen]).toStrictEqual([
          {
            code: "server",
            message:
              "puppy/client could not send the meta of trip/b.txt to the s3Handler route as JSON: Do not know how to serialize a BigInt. Set meta to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.",
            retryable: false,
          },
          [],
          [],
        ]);
      })
  );

  it.effect(
    "opens a multipart upload through the route, and resumes it under the same grant after S3 fails a part",
    () =>
      Effect.gen(function* resume() {
        const route = routeFor(() => ({
          key: () => "videos/v.bin",
          owner: "user-1",
        }));

        const seen = serve(route, (request, url) =>
          url.searchParams.get("partNumber") === "2" &&
          seen.filter(({ query }) => query.partNumber === "2").length === 1
            ? new Response("<Error><Code>InternalError</Code></Error>", {
                status: 500,
              })
            : s3Answer(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app, multipart: true }).upload,
          [textFile("v.bin", "video/mp4", 5 * 1024 * 1024 + 1)]
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(outcome.completed.map(({ result }) => result.key)).toStrictEqual(
          ["videos/v.bin"]
        );
        expect(
          seen
            .filter((request) => request.place === app)
            .map((request) => [typeOf(request), operationOf(request)])
        ).toStrictEqual([
          ["start", ""],
          ["open", ""],
          ["sign", "uploadPart"],
          ["sign", "uploadPart"],
          ["sign", "uploadPart"],
          ["sign", "completeMultipartUpload"],
        ]);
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

                return Response.json(
                  {
                    code: "forbidden",
                    message:
                      "The upload grant expired. Retry the file to start the upload again.",
                  },
                  { status: 403 }
                );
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

        expect(first.failed.map(({ error }) => error.message)).toStrictEqual([
          "The upload grant expired. Retry the file to start the upload again.",
        ]);

        uploader.retry(first.failed[0]?.id);

        yield* until(uploader, ({ status }) => status === "done");
        expect(
          uploader.getSnapshot().files.map(({ status }) => status)
        ).toStrictEqual(["complete"]);
        expect(
          seen
            .filter((request) => request.place === app)
            .map((request) => [typeOf(request), operationOf(request)])
        ).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["start", ""],
          ["sign", "putObject"],
        ]);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "completes the file with nothing when the route's onUploaded returns nothing",
    () =>
      Effect.gen(function* confirmedSilently() {
        const route = s3Handler({
          ...routeOptions(() => ({
            key: (file) => `avatars/user-1/${file.name}`,
            owner: "user-1",
          })),
          onUploaded: (): Promise<void> => Promise.resolve(),
        });

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(
          outcome.completed.map(({ name, result }) => [name, result])
        ).toStrictEqual([["a.txt", undefined]]);
      })
  );

  it.effect(
    "confirms the stored file at a route with onUploaded, and resolves to what the hook returned",
    () =>
      Effect.gen(function* confirmed() {
        const saved: VerifiedUpload[] = [];
        const route = confirmingRoute(saved);

        const seen = serve(route, (request, url) =>
          storing(seen)(request, url)
        );

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect(outcome.failed).toStrictEqual([]);
        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { avatar: "user-1:avatars/user-1/a.txt" },
        ]);
        expect(saved).toStrictEqual([
          { key: "avatars/user-1/a.txt", size: 4, type: "text/plain" },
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
      multipart: false,
      route: [
        ["start", ""],
        ["sign", "putObject"],
        ["complete", ""],
        ["complete", ""],
      ],
      s3: ["PUT", "HEAD"],
    },
    {
      multipart: true,
      route: [
        ["start", ""],
        ["open", ""],
        ["sign", "uploadPart"],
        ["sign", "completeMultipartUpload"],
        ["complete", ""],
        ["complete", ""],
      ],
      s3: ["POST uploads", "PUT partNumber uploadId", "POST uploadId", "HEAD"],
    },
  ])(
    "fails the file when complete answers 503, and retry with multipart $multipart sends only the complete message",
    ({ multipart, route: routeCalls, s3: s3Calls }) =>
      Effect.gen(function* busyComplete() {
        const saved: VerifiedUpload[] = [];
        const route = confirmingRoute(saved);

        const seen = serve(
          refusingFirstComplete(route, new Response("busy", { status: 503 })),
          (request, url) => storing(seen)(request, url)
        );

        const uploader = s3Upload<typeof route>({
          endpoint: app,
          multipart,
        }).uploader({ retry: { attempts: 1 } });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        expect(first.failed.map(({ error }) => error)).toStrictEqual([
          {
            code: "server",
            message: `The s3Handler route ${app} answered 503. Try again later.`,
            retryable: true,
          },
        ]);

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

  it.live(
    "forgets the grant when complete answers 403, and retry starts the file over with a new start",
    () =>
      Effect.gen(function* refusedComplete() {
        const saved: VerifiedUpload[] = [];
        const route = confirmingRoute(saved);

        const seen = serve(
          refusingFirstComplete(
            route,
            Response.json(
              {
                code: "forbidden",
                message:
                  "The upload grant expired. Retry the file to start the upload again.",
              },
              { status: 403 }
            )
          ),
          (request, url) => storing(seen)(request, url)
        );

        const uploader = s3Upload<typeof route>({ endpoint: app }).uploader();

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const first = yield* run(uploader.upload);

        expect(first.failed.map(({ error }) => error.code)).toStrictEqual([
          "forbidden",
        ]);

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
        expect(routeLog(seen)).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["complete", ""],
          ["start", ""],
          ["sign", "putObject"],
          ["complete", ""],
        ]);
        expect(s3Log(seen)).toStrictEqual(["PUT", "PUT", "HEAD"]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "starts the file over with a new start on its own when complete finds no object at S3",
    () =>
      Effect.gen(function* missingObject() {
        const saved: VerifiedUpload[] = [];
        const route = confirmingRoute(saved);
        let heads = 0;

        const seen = serve(route, (request, url) => {
          if (request.method === "HEAD") {
            heads += 1;

            return heads === 1
              ? new Response(null, { status: 404 })
              : storedAs(seen, url);
          }

          return s3Answer(request, url);
        });

        const uploader = s3Upload<typeof route>({ endpoint: app }).uploader({
          retry: { attempts: 2 },
        });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            uploader.destroy();
          })
        );
        uploader.add([textFile("a.txt", "text/plain")]);

        const outcome = yield* run(uploader.upload);

        expect(outcome.completed.map(({ result }) => result)).toStrictEqual([
          { avatar: "user-1:avatars/user-1/a.txt" },
        ]);
        expect(routeLog(seen)).toStrictEqual([
          ["start", ""],
          ["sign", "putObject"],
          ["complete", ""],
          ["start", ""],
          ["sign", "putObject"],
          ["complete", ""],
        ]);
        expect(s3Log(seen)).toStrictEqual(["PUT", "HEAD", "PUT", "HEAD"]);
      }).pipe(Effect.scoped)
  );
});

const captionedRoute = (saved: [string, unknown][]) =>
  s3Handler({
    ...routeOptions(() => ({ deny: "unused" })),
    authorize: () => ({
      key: (file) => `albums/user-1/${file.relativePath ?? file.name}`,
      owner: "user-1",
    }),
    meta: Schema.toStandardSchemaV1(
      Schema.Struct({ caption: Schema.String, rating: Schema.NumberFromString })
    ),
    onUploaded: ({ meta, object }) => {
      saved.push([object.key, meta]);

      return { caption: meta.caption, key: object.key };
    },
  });

const routeRequests = (seen: readonly Seen[]) =>
  seen.flatMap((request) =>
    request.place === app
      ? [
          {
            credentials: request.credentials,
            headers: request.headers,
            type: typeOf(request),
          },
        ]
      : []
  );

const s3Requests = (seen: readonly Seen[]) =>
  seen.flatMap(({ credentials, headers, method, place }) =>
    place === app
      ? []
      : [{ credentials, headers: Object.keys(headers), method }]
  );

describe("s3Upload with endpoint, authenticated", () => {
  it.effect(
    "sends the headers record and credentials to the route on start, open, sign and complete, and never to S3",
    () =>
      Effect.gen(function* authenticated() {
        const route = confirmingRoute([]);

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
        expect(routeRequests(seen)).toStrictEqual(
          ["start", "open", "sign", "sign", "sign", "complete"].map((type) => ({
            credentials: "include",
            headers: routed,
            type,
          }))
        );
        expect(s3Requests(seen)).toStrictEqual([
          {
            credentials: "same-origin",
            headers: ["content-type"],
            method: "POST",
          },
          { credentials: "omit", headers: [], method: "PUT" },
          { credentials: "omit", headers: [], method: "PUT" },
          { credentials: "omit", headers: ["content-type"], method: "POST" },
          { credentials: "same-origin", headers: [], method: "HEAD" },
        ]);
      })
  );

  it.effect(
    "runs a headers function before each route request with a live signal, and sends what it answered that time",
    () =>
      Effect.gen(function* freshHeaders() {
        const route = confirmingRoute([]);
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
        expect(routeRequests(seen)).toStrictEqual(
          ["start", "sign", "complete"].map((type, index) => ({
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
              "x-csrf": `token-${index + 1}`,
            },
            type,
          }))
        );
        expect([aborted, s3Requests(seen)]).toStrictEqual([
          [false, false, false],
          [
            { credentials: "omit", headers: ["content-type"], method: "PUT" },
            { credentials: "same-origin", headers: [], method: "HEAD" },
          ],
        ]);
      })
  );

  it.effect.each([
    {
      headers: () => Promise.resolve({ authorization: 42 }),
      message:
        "puppy/client could not build the route's request headers from the headers option of s3Upload: it did not return an object of string values. Return an object of header names to string values.",
      name: "a value that is not a record of strings",
    },
    {
      headers: () => Promise.reject(new Error("the session expired")),
      message:
        "puppy/client could not build the route's request headers from the headers option of s3Upload: the session expired. Return an object of header names to string values.",
      name: "a rejection",
    },
    {
      headers: { "bad header": "x" },
      message:
        "puppy/client could not build the route's request headers from the headers option of s3Upload: a header name or value is not valid in an HTTP request. Return an object of header names to string values.",
      name: "a header name HTTP refuses",
    },
  ])(
    "fails the batch without a request when headers gives $name",
    ({ headers, message }) =>
      Effect.gen(function* badHeaders() {
        const seen = serve(confirmingRoute([]));

        const outcome = yield* run(
          // @ts-expect-error -- the test passes headers a JavaScript caller could, which the types reject.
          s3Upload({ endpoint: app, headers }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect([outcome.error, seen]).toStrictEqual([
          { code: "server", message, retryable: false },
          [],
        ]);
      })
  );
});

describe("s3Upload with endpoint, paths and meta", () => {
  it.effect(
    "sends each file's relativePath and meta to the route, which keys the file by its folder and passes the parsed meta to onUploaded",
    () =>
      Effect.gen(function* pathsAndMeta() {
        const saved: [string, unknown][] = [];
        const route = captionedRoute(saved);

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
        expect(
          saved.toSorted(([left], [right]) => left.localeCompare(right))
        ).toStrictEqual([
          ["albums/user-1/b.txt", { caption: "about b.txt", rating: 4 }],
          [
            "albums/user-1/trip/day-1/a.txt",
            { caption: "about a.txt", rating: 4 },
          ],
        ]);
      })
  );

  it.effect(
    "fails the batch as bad_input with the route's message when a file's meta does not match the meta schema",
    () =>
      Effect.gen(function* invalidMeta() {
        const route = captionedRoute([]);
        const seen = serve(route);

        const outcome = yield* run(
          s3Upload<typeof route, { readonly caption: string }>({
            endpoint: app,
          }).upload,
          [textFile("a.txt", "text/plain")],
          { meta: () => ({ caption: "hi" }) }
        );

        const message =
          "The meta of a.txt is not valid: rating: Missing key. Set meta that matches the meta schema of this route.";

        expect([outcome.error, s3Log(seen)]).toStrictEqual([
          {
            code: "bad_input",
            data: { code: "bad_input", message },
            message,
            retryable: false,
          },
          [],
        ]);
      })
  );

  it.effect(
    "uploads a file added with an empty relativePath or one that is not a path inside a folder as a file with no folder, beside a sibling that keeps its folder",
    () =>
      Effect.gen(function* loosePaths() {
        const route = routeFor(() => ({
          key: (file) =>
            `avatars/user-1/${file.relativePath ?? `loose/${file.name}`}`,
          owner: "user-1",
        }));

        serve(route);

        const outcome = yield* run(
          s3Upload<typeof route>({ endpoint: app }).upload,
          [
            { file: textFile("a.txt", "text/plain"), relativePath: "" },
            {
              file: textFile("b.txt", "text/plain"),
              relativePath: "/home/b.txt",
            },
            {
              file: textFile("c.txt", "text/plain"),
              relativePath: "trip/c.txt",
            },
          ]
        );

        expect([
          outcome.error,
          outcome.completed.map(({ relativePath, result }) => [
            relativePath,
            result.key,
          ]),
        ]).toStrictEqual([
          null,
          [
            [null, "avatars/user-1/loose/a.txt"],
            [null, "avatars/user-1/loose/b.txt"],
            ["trip/c.txt", "avatars/user-1/trip/c.txt"],
          ],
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

        const message =
          'x/a.txt and y/a.txt would both upload to the key "avatars/user-1/a.txt", so one would overwrite the other. Return a key from authorize that includes the file\'s relativePath or a random id, so each file in a batch gets its own key.';

        expect([outcome.error, outcome.completed, s3Log(seen)]).toStrictEqual([
          {
            code: "bad_input",
            data: { code: "bad_input", message },
            message,
            retryable: false,
          },
          [],
          [],
        ]);
      })
  );
});
