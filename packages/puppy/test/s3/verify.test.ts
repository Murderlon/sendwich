import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { s3Upload } from "puppy/client";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run } from "../client/fixtures.js";

const minio = "http://localhost:9002/puppy";

const app = "https://app.example.com/api/uploads/notes";

const route = s3Handler({
  accept: ["text/plain"],
  authorize: () => ({
    key: (file) => `verified/${file.name}`,
    owner: "user-1",
  }),
  bucket: {
    credentials: {
      accessKeyId: "puppyminio",
      secretAccessKey: "puppyminiosecret",
    },
    endpoint: minio,
    region: "us-east-1",
  },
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

const fetched = (url: string) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back from MinIO through the platform fetch
    platformFetch(url).then((response) =>
      response.arrayBuffer().then((body) => ({
        size: body.byteLength,
        status: response.status,
        type: response.headers.get("content-type"),
      }))
    )
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.skipIf(process.env.PUPPY_MINIO !== "1")(
  "s3Handler verify and url on MinIO",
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
            key: `verified/${name}`,
            meta: undefined,
            size,
            type: "text/plain",
          });
          const unsigned = yield* fetched(`${minio}/verified/${name}`);

          const signed = yield* fetched(
            yield* Effect.promise(() => route.url(`verified/${name}`))
          );

          expect([unsigned.status, signed]).toStrictEqual([
            403,
            { size, status: 200, type: "text/plain" },
          ]);
        }),
      30_000
    );
  }
);
