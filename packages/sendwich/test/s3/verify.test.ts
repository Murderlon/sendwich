import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { s3Upload } from "sendwich/client";
import { s3Bucket, s3Handler } from "sendwich/server";
import { afterEach, vi } from "vitest";

import { run } from "../client/fixtures.js";
import { sign } from "./backend.js";

const minio = "http://localhost:9002/sendwich";

const app = "https://app.example.com/api/uploads/notes";

const bucket = s3Bucket({
  credentials: {
    accessKeyId: "sendwichminio",
    secretAccessKey: "sendwichminiosecret",
  },
  endpoint: minio,
  region: "us-east-1",
});

const route = s3Handler({
  accept: ["text/plain"],
  authorize: () => ({
    key: (file) => `verified/${file.name}`,
    owner: "user-1",
  }),
  bucket,
  name: "notes",
  secret: "a test secret that is at least 32 bytes long",
});

const platformFetch = globalThis.fetch;

const mount = () => {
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

const notes = (name: string, size: number) =>
  new File(
    [Uint8Array.from({ length: size }, (_, index) => 97 + (index % 26))],
    name,
    { type: "text/plain" }
  );

const uploaded = (file: File, multipart = false) =>
  run(s3Upload<typeof route>({ endpoint: app, multipart }).upload, [file]).pipe(
    Effect.map(({ completed, failed }) => {
      expect(failed).toStrictEqual([]);

      return completed.map(({ result }) => result);
    })
  );

const fetched = (url: string, headers: Record<string, string> = {}) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back from MinIO through the platform fetch
    platformFetch(url, { headers }).then((response) =>
      response.arrayBuffer().then((body) => ({
        size: body.byteLength,
        status: response.status,
        type: response.headers.get("content-type"),
      }))
    )
  );

const signedPut = Schema.decodeUnknownEffect(
  Schema.Struct({
    headers: Schema.Record(Schema.String, Schema.String),
    url: Schema.String,
  })
);

const putAgain = (token: string, body: string) =>
  Effect.gen(function* putWithGrant() {
    const put = yield* Effect.promise(() =>
      route(
        new Request(app, {
          body: JSON.stringify({
            grant: token,
            operation: "putObject",
            type: "sign",
          }),
          method: "POST",
        })
      ).then((response) => response.json())
    ).pipe(Effect.flatMap(signedPut), Effect.orDie);

    return yield* Effect.promise(() =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test stores bytes in MinIO through the platform fetch, as the browser would
      platformFetch(put.url, {
        body,
        headers: put.headers,
        method: "PUT",
      }).then((response) => response.status)
    );
  });

const etagAt = (key: string) =>
  sign("HEAD", key).pipe(
    Effect.flatMap((url) =>
      Effect.promise(() =>
        // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the ETag MinIO answers through the platform fetch
        platformFetch(url, { method: "HEAD" }).then((response) =>
          response.headers.get("etag")
        )
      )
    )
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.skipIf(process.env.SENDWICH_MINIO !== "1")(
  "s3Handler verify and s3Bucket url and remove on MinIO",
  () => {
    it.live.each([
      { multipart: false, name: "single.txt", size: 23 },
      { multipart: true, name: "parts.txt", size: 5 * 1024 * 1024 + 5 },
    ])(
      "verifies $name after s3Upload stores it, and signs a GET that reads it from the private bucket",
      ({ multipart, name, size }) =>
        Effect.gen(function* verifyStored() {
          mount();

          const [result] = yield* uploaded(notes(name, size), multipart);

          expect(result?.key).toBe(`verified/${name}`);
          expect(
            yield* Effect.promise(() =>
              route.verify(result?.token ?? "", { owner: "user-1" })
            )
          ).toStrictEqual({
            etag: yield* etagAt(`verified/${name}`),
            key: `verified/${name}`,
            meta: undefined,
            name,
            size,
            type: "text/plain",
          });
          const unsigned = yield* fetched(`${minio}/verified/${name}`);

          const signed = yield* fetched(
            yield* Effect.promise(() => bucket.url(`verified/${name}`))
          );

          expect([unsigned.status, signed]).toStrictEqual([
            403,
            { size, status: 200, type: "text/plain" },
          ]);
        }),
      30_000
    );

    it.live(
      "gives verify an ETag that changes when the grant stores other bytes of the same size and type, and holds when it stores the same bytes, so a read pinned with If-Match answers 412 after the swap",
      () =>
        Effect.gen(function* swapped() {
          mount();

          const original = "abcdefghijklmnopqrstuvw";

          const [result] = yield* uploaded(
            new File([original], "swapped.txt", { type: "text/plain" })
          );

          const token = result?.token ?? "";

          const verifiedEtag = Effect.promise(() =>
            route.verify(token, { owner: "user-1" })
          ).pipe(Effect.map(({ etag }) => etag));

          const first = yield* verifiedEtag;

          const swapStatus = yield* putAgain(
            token,
            "z".repeat(original.length)
          );

          const afterSwap = yield* verifiedEtag;

          const pinned = yield* fetched(
            yield* Effect.promise(() => bucket.url("verified/swapped.txt")),
            { "if-match": first }
          );

          const restoreStatus = yield* putAgain(token, original);
          const afterRestore = yield* verifiedEtag;

          expect([swapStatus, restoreStatus, pinned.status]).toStrictEqual([
            200, 200, 412,
          ]);
          expect(first).toMatch(/^".+"$/u);
          expect(afterSwap).not.toBe(first);
          expect(afterRestore).toBe(first);
        }),
      30_000
    );

    it.live(
      "removes stored objects, resolves for a key MinIO never held, and resolves again when the same keys are removed twice",
      () =>
        Effect.gen(function* removeStored() {
          mount();

          const results = yield* uploaded(notes("removed.txt", 23));
          const kept = yield* uploaded(notes("kept.txt", 23));
          const keys = [...results, ...kept].map((result) => result?.key ?? "");

          const statuses = Effect.all(
            keys.map((key) =>
              Effect.promise(() => bucket.url(key)).pipe(
                Effect.flatMap((url) => fetched(url)),
                Effect.map(({ status }) => status)
              )
            )
          );

          const before = yield* statuses;
          const removal = ["verified/removed.txt", "verified/never-held.txt"];

          yield* Effect.promise(() => bucket.remove(removal));

          const after = yield* statuses;

          yield* Effect.promise(() => bucket.remove(removal));

          expect([keys, before, after, yield* statuses]).toStrictEqual([
            ["verified/removed.txt", "verified/kept.txt"],
            [200, 200],
            [404, 200],
            [404, 200],
          ]);
        }),
      30_000
    );

    it.live(
      "signs a GET whose answer carries the Content-Disposition that download names",
      () =>
        Effect.gen(function* namedDownload() {
          mount();

          const [result] = yield* uploaded(notes("download.txt", 23));

          const url = yield* Effect.promise(() =>
            bucket.url(result?.key ?? "", {
              download: 'résumé "final".txt',
            })
          );

          const answered = yield* Effect.promise(() =>
            // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the download headers MinIO answers through the platform fetch
            platformFetch(url).then((response) => [
              response.status,
              response.headers.get("content-disposition"),
            ])
          );

          expect(answered).toStrictEqual([
            200,
            `attachment; filename="r_sum_ _final_.txt"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.txt`,
          ]);
        }),
      30_000
    );
  }
);
