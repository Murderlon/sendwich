import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { s3Upload } from "puppy/client";
import { s3Handler } from "puppy/server";
import { afterEach, vi } from "vitest";

import { run, textFile } from "./fixtures.js";
import {
  app,
  confirmingRoute,
  routeFor,
  routeOptions,
  routeRequests,
  s3Log,
  s3Requests,
  serve,
  storing,
  typeOf,
} from "./route-fixtures.js";

const captionedRoute = (saved: [string, unknown][]) =>
  s3Handler({
    ...routeOptions<{ readonly caption: string; readonly rating: number }>(
      () => ({
        key: (file) => `albums/user-1/${file.relativePath ?? file.name}`,
        owner: "user-1",
      })
    ),
    meta: Schema.toStandardSchemaV1(
      Schema.Struct({ caption: Schema.String, rating: Schema.NumberFromString })
    ),
    onUploaded: ({ meta, object }) => {
      saved.push([object.key, meta]);

      return { caption: meta.caption, key: object.key };
    },
  });

const serverMessage = "The upload did not go through. Try again later.";

const refusedMessage = "The upload was refused. Check the file and try again.";

afterEach(() => {
  vi.unstubAllGlobals();
});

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
        ]).toStrictEqual([false, ["omit", "omit"]]);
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
        "puppy/client could not build the route's request headers from the headers option of s3Upload: it did not return an object of string values. Return an object of header names to string values.",
      headers: () => Promise.resolve({ authorization: 42 }),
      name: "a value that is not a record of strings",
    },
    {
      detail:
        "puppy/client could not build the route's request headers from the headers option of s3Upload: the session expired. Return an object of header names to string values.",
      headers: () => Promise.reject(new Error("the session expired")),
      name: "a rejection",
    },
    {
      detail:
        "puppy/client could not build the route's request headers from the headers option of s3Upload: a header name or value is not valid in an HTTP request. Return an object of header names to string values.",
      headers: { "bad header": "x" },
      name: "a header name HTTP refuses",
    },
  ])(
    "fails the batch without a request when headers gives $name",
    ({ detail, headers }) =>
      Effect.gen(function* badHeaders() {
        const seen = serve(confirmingRoute([]));

        const outcome = yield* run(
          // @ts-expect-error -- the test passes headers a JavaScript caller could, which the types reject.
          s3Upload({ endpoint: app, headers }).upload,
          [textFile("a.txt", "text/plain")]
        );

        expect([outcome.error, seen]).toStrictEqual([
          { code: "server", detail, message: serverMessage, retryable: false },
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

        expect([outcome.error, seen]).toStrictEqual([
          {
            code: "server",
            detail:
              "puppy/client could not send the meta of trip/a.txt to the s3Handler route as JSON: Do not know how to serialize a BigInt. Set meta to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.",
            message: serverMessage,
            retryable: false,
          },
          [],
        ]);
      })
  );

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
          s3Upload<typeof route>({ endpoint: app }).upload,
          [textFile("a.txt", "text/plain")],
          // @ts-expect-error -- the test sends meta the route's meta schema refuses, as a JavaScript caller could, which the types reject.
          { meta: () => ({ caption: "hi" }) }
        );

        const detail =
          "The meta of a.txt is not valid: rating: Missing key. Set meta that matches the meta schema of this route.";

        expect([outcome.error, s3Log(seen)]).toStrictEqual([
          {
            code: "bad_input",
            data: { code: "bad_input", detail, message: refusedMessage },
            detail,
            message: refusedMessage,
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

        const detail =
          'x/a.txt and y/a.txt would both upload to the key "avatars/user-1/a.txt", so one would overwrite the other. Return a key from authorize that includes the file\'s relativePath or a random id, so each file in a batch gets its own key.';

        expect([outcome.error, outcome.completed, s3Log(seen)]).toStrictEqual([
          {
            code: "bad_input",
            data: { code: "bad_input", detail, message: refusedMessage },
            detail,
            message: refusedMessage,
            retryable: false,
          },
          [],
          [],
        ]);
      })
  );
});
