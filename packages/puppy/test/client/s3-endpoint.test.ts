import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload } from "puppy/client";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run, textFile, until } from "./fixtures.js";
import {
  app,
  confirmingRoute,
  routeFor,
  routeLog,
  routeOptions,
  s3Answer,
  s3Log,
  serve,
  storedAs,
  storing,
} from "./route-fixtures.js";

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

        yield* until(uploader, ({ status }) => status === "done");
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
          message: "The upload did not go through. Try again later.",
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
