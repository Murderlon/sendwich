import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { s3Upload } from "puppy/client";
import type { ClaimedFile, VerifiedUpload } from "puppy/server";
import { s3Handler, UploadRefusedError } from "puppy/server";
import { afterEach, vi } from "vitest";

import { startResponse } from "../../src/protocol/endpoint.js";
import { run } from "../client/fixtures.js";

const minio = "http://localhost:9002/puppy";

const app = "https://app.example.com/api/uploads/notes";

const optionsNaming = (key: (name: string) => string) => ({
  accept: ["text/plain"],
  authorize: () => ({
    key: (file: ClaimedFile) => key(file.name),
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

const routeNaming = (key: (name: string) => string) =>
  s3Handler(optionsNaming(key));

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

const settled = <A>(promise: () => Promise<A>) =>
  Effect.promise(promise).pipe(
    Effect.exit,
    Effect.map((exit) =>
      Exit.isFailure(exit) ? Cause.squash(exit.cause) : exit.value
    )
  );

const notes = (name: string, size: number) =>
  new File(
    [Uint8Array.from({ length: size }, (_, index) => 97 + (index % 26))],
    name,
    { type: "text/plain" }
  );

const uploaded = (file: File, multipart = false) =>
  run(
    s3Upload<ReturnType<typeof routeNaming>>({ endpoint: app, multipart })
      .upload,
    [file]
  ).pipe(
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
          const route = routeNaming((file) => `verified/${file}`);

          mount(route);

          const [result] = yield* uploaded(notes(name, size), multipart);

          expect(result?.key).toBe(`verified/${name}`);
          expect(
            yield* Effect.promise(() =>
              route.verify(result?.token ?? "", { owner: "user-1" })
            )
          ).toStrictEqual({
            key: `verified/${name}`,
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

    it.live.each([
      { multipart: false, name: "single.txt", size: 23 },
      { multipart: true, name: "parts.txt", size: 5 * 1024 * 1024 + 5 },
    ])(
      "runs onUploaded once for $name after s3Upload stores it, and answers the URL it signed to the client",
      ({ multipart, name, size }) =>
        Effect.gen(function* confirmStored() {
          const recorded: [VerifiedUpload, string][] = [];

          const route = s3Handler({
            ...optionsNaming((file) => `confirmed/${file}`),
            onUploaded: ({ object, owner, url }) => {
              recorded.push([object, owner]);

              return url(object.key).then((signed) => ({
                key: object.key,
                url: signed,
              }));
            },
          });

          mount(route);

          const outcome = yield* run(
            s3Upload<typeof route>({ endpoint: app, multipart }).upload,
            [notes(name, size)]
          );

          expect(outcome.failed).toStrictEqual([]);
          expect(recorded).toStrictEqual([
            [{ key: `confirmed/${name}`, size, type: "text/plain" }, "user-1"],
          ]);

          const [result] = outcome.completed.map((file) => file.result);

          expect(result?.key).toBe(`confirmed/${name}`);
          expect(yield* fetched(result?.url ?? "")).toStrictEqual({
            size,
            status: 200,
            type: "text/plain",
          });
        }),
      30_000
    );

    it.live("answers not_found for a token whose bytes never reached S3", () =>
      Effect.gen(function* unfinished() {
        const route = routeNaming((file) => `verified/${file}`);

        const answer = yield* Effect.promise(() =>
          route(
            new Request(app, {
              body: JSON.stringify({
                files: [
                  {
                    name: "never.txt",
                    relativePath: null,
                    size: 5,
                    type: "text/plain",
                  },
                ],
                type: "start",
              }),
              method: "POST",
            })
          ).then((response) => response.json())
        );

        const { files } =
          yield* Schema.decodeUnknownEffect(startResponse)(answer);

        expect(
          yield* settled(() =>
            route.verify(files[0]?.grant ?? "", { owner: "user-1" })
          )
        ).toStrictEqual(
          new UploadRefusedError(
            "not_found",
            "S3 has no object at verified/never.txt, so the upload has not finished. Save the upload once the file is complete, or upload it again."
          )
        );
      }).pipe(Effect.orDie)
    );

    it.live(
      "answers conflict for the first token once a second upload of another size replaces the key",
      () =>
        Effect.gen(function* replaced() {
          const route = routeNaming(() => "verified/fixed.txt");

          mount(route);

          const [first] = yield* uploaded(notes("first.txt", 10));
          const [second] = yield* uploaded(notes("second.txt", 12));

          const verify = (token = "") =>
            settled(() => route.verify(token, { owner: "user-1" }));

          expect([
            yield* verify(first?.token),
            yield* verify(second?.token),
          ]).toStrictEqual([
            new UploadRefusedError(
              "conflict",
              "The object at verified/fixed.txt holds 12 bytes of text/plain, and the upload was granted 10 bytes of text/plain, so another upload replaced it. Upload the file again."
            ),
            { key: "verified/fixed.txt", size: 12, type: "text/plain" },
          ]);
        }),
      30_000
    );
  }
);
