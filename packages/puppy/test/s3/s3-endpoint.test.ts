import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { s3Upload } from "puppy/client";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run } from "../client/fixtures.js";

const minio = "http://localhost:9002/puppy";

const app = "https://app.example.com/api/uploads/trips";

const bucket = {
  credentials: {
    accessKeyId: "puppyminio",
    secretAccessKey: "puppyminiosecret",
  },
  endpoint: minio,
  region: "us-east-1",
};

const secret = "a test secret that is at least 32 bytes long";

const platformFetch = globalThis.fetch;

const mount = (route: (request: Request) => Promise<Response>) => {
  vi.stubGlobal(
    "fetch",
    (input: Request | URL | string, init?: RequestInit) => {
      const request = new Request(input, init);

      if (request.url === app) {
        return route(request);
      }

      // @effect-diagnostics-next-line globalFetch:off -- requests other than the route's go to MinIO through the platform fetch
      return platformFetch(request);
    }
  );
};

const read = (url: string) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back from MinIO through the platform fetch
    platformFetch(url).then((response) =>
      response.text().then((body) => ({ body, status: response.status }))
    )
  );

const note = (name: string, body: string) =>
  new File([body], name, { type: "text/plain" });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.skipIf(process.env.PUPPY_MINIO !== "1")(
  "s3Upload with endpoint on MinIO",
  () => {
    it.live(
      "sends its headers to the route, which keys each file by its folder, and MinIO stores it there",
      () =>
        Effect.gen(function* folderKeys() {
          const route = s3Handler({
            authorize: ({ request }) =>
              request.headers.get("authorization") === "Bearer t0ken"
                ? {
                    key: (file) =>
                      `trips/user-1/${file.relativePath ?? file.name}`,
                    owner: "user-1",
                  }
                : { deny: "Please sign in" },
            bucket,
            name: "trips",
            secret,
          });

          mount(route);

          const files = [
            {
              file: note("a.txt", "day one"),
              relativePath: "trip/day-1/a.txt",
            },
            {
              file: note("a.txt", "day two"),
              relativePath: "trip/day-2/a.txt",
            },
          ];

          const signedIn = yield* run(
            s3Upload<typeof route>({
              endpoint: app,
              headers: () => Promise.resolve({ authorization: "Bearer t0ken" }),
            }).upload,
            files
          );

          const signedOut = yield* run(
            s3Upload<typeof route>({ endpoint: app }).upload,
            files
          );

          expect(signedIn.failed).toStrictEqual([]);
          expect(
            signedIn.completed.map(({ result }) => result.key)
          ).toStrictEqual([
            "trips/user-1/trip/day-1/a.txt",
            "trips/user-1/trip/day-2/a.txt",
          ]);
          expect([
            yield* read(
              yield* Effect.promise(() =>
                route.url("trips/user-1/trip/day-1/a.txt")
              )
            ),
            yield* read(
              yield* Effect.promise(() =>
                route.url("trips/user-1/trip/day-2/a.txt")
              )
            ),
          ]).toStrictEqual([
            { body: "day one", status: 200 },
            { body: "day two", status: 200 },
          ]);
          expect(signedOut.error).toMatchObject({
            code: "forbidden",
            message: "Please sign in",
          });
        }),
      30_000
    );

    it.live.each([
      { multipart: false, name: "single.txt", size: 23 },
      { multipart: true, name: "parts.txt", size: 5 * 1024 * 1024 + 5 },
    ])(
      "passes the meta of $name through its grant to onUploaded, parsed by the route's meta schema",
      ({ multipart, name, size }) =>
        Effect.gen(function* metaToHook() {
          const recorded: unknown[] = [];

          const route = s3Handler({
            authorize: () => ({
              key: (file) => `rated/${file.meta.rating}/${file.name}`,
              owner: "user-1",
            }),
            bucket,
            meta: Schema.toStandardSchemaV1(
              Schema.Struct({
                caption: Schema.String,
                rating: Schema.NumberFromString,
              })
            ),
            name: "trips",
            onUploaded: ({ meta, object }) => {
              recorded.push([object.key, meta]);

              return { caption: meta.caption };
            },
            secret,
          });

          mount(route);

          const outcome = yield* run(
            s3Upload<typeof route>({ endpoint: app, multipart }).upload,
            [note(name, "x".repeat(size))],
            { meta: () => ({ caption: "at the beach", rating: "5" }) }
          );

          expect(outcome.failed).toStrictEqual([]);
          expect([
            outcome.completed.map(({ result }) => result),
            recorded,
          ]).toStrictEqual([
            [{ caption: "at the beach" }],
            [[`rated/5/${name}`, { caption: "at the beach", rating: 5 }]],
          ]);
        }),
      30_000
    );

    it.live(
      "refuses a batch whose key function names two files one key, and MinIO stores neither",
      () =>
        Effect.gen(function* collidingKeys() {
          const route = s3Handler({
            authorize: () => ({
              key: (file) => `collided/${file.name}`,
              owner: "user-1",
            }),
            bucket,
            name: "trips",
            secret,
          });

          mount(route);

          const outcome = yield* run(
            s3Upload<typeof route>({ endpoint: app }).upload,
            [
              { file: note("a.txt", "day one"), relativePath: "day-1/a.txt" },
              { file: note("a.txt", "day two"), relativePath: "day-2/a.txt" },
            ]
          );

          expect([
            outcome.error?.code,
            outcome.error?.message,
            outcome.completed,
            yield* read(
              yield* Effect.promise(() => route.url("collided/a.txt"))
            ).pipe(
              Effect.map(({ body, status }) => ({
                missing: body.includes("<Code>NoSuchKey</Code>"),
                status,
              }))
            ),
          ]).toStrictEqual([
            "bad_input",
            'day-1/a.txt and day-2/a.txt would both upload to the key "collided/a.txt", so one would overwrite the other. Return a key from authorize that includes the file\'s relativePath or a random id, so each file in a batch gets its own key.',
            [],
            { missing: true, status: 404 },
          ]);
        }),
      30_000
    );
  }
);
