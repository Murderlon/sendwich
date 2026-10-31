import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload } from "puppy/client";
import type { Authorization } from "puppy/server";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run, textFile, until } from "./fixtures.js";

const app = "https://app.example.com/api/uploads";

const bucket = "https://photos.s3.us-east-1.amazonaws.com";

interface Seen {
  readonly method: string;
  readonly place: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: string;
}

const routeFor = (authorize: () => Authorization) =>
  s3Handler({
    authorize,
    bucket: {
      credentials: {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      },
      endpoint: bucket,
      region: "us-east-1",
    },
    maxSize: "20MiB",
    name: "avatars",
    secret: "a test secret that is at least 32 bytes long",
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

const storedAs = (seen: readonly Seen[], url: URL) =>
  new Response(null, {
    headers: {
      "content-length": String(
        seen.find(
          ({ method, place }) =>
            method === "PUT" && place === `${url.origin}${url.pathname}`
        )?.body.length ?? 0
      ),
      "content-type": "text/plain",
    },
  });

const typeOf = ({ body }: Seen) =>
  body.startsWith("{")
    ? (/"type":"(?<type>\w+)"/u.exec(body)?.groups?.type ?? "")
    : "";

const operationOf = ({ body }: Seen) =>
  /"operation":"(?<operation>\w+)"/u.exec(body)?.groups?.operation ?? "";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("s3Upload with endpoint", () => {
  it.effect(
    "starts the batch once at the route, then PUTs each file at the key authorize named with its signed length and type, and answers a token verify takes",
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

        const outcome = yield* run(s3Upload({ endpoint: app }).upload, [
          textFile("a.txt", "text/plain"),
          textFile("b.txt", "text/plain"),
        ]);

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
          s3Upload({ endpoint: app, multipart: true }).upload,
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

        yield* until(uploader, ({ status }) => status === "complete");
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
});
