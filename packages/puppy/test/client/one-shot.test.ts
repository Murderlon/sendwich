import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { createClient } from "puppy/client";
import type { Progress } from "puppy/client";
import { createPuppy, PuppyError } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { expectTypeOf, vi } from "vitest";

import { endpoint, jpeg, pngFile, secret } from "./fixtures.js";

interface Context {
  readonly user: string | null;
}

const build = () => {
  const p = createPuppy<Context>({
    formatError: ({ error }) => ({
      message: `${error.code}: ${error.message}`,
    }),
    secret,
    storage: memoryStorage({ publicUrl: "/files" }),
  });

  return p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: ({ context }) => {
        if (context.user === null) {
          throw new PuppyError("forbidden", "Sign in to change your avatar");
        }

        return { userId: context.user };
      },
      maxSize: "1KB",
      onUploaded: ({ claims, file }) => ({
        avatarKey: file.key,
        userId: claims.userId,
      }),
    }),
    folder: p.route({
      accept: ["image/png"],
      authorize: ({ files }) => ({
        paths: files.map(({ relativePath }) => relativePath),
      }),
      maxFiles: 10,
      onUploaded: ({ claims, file }) => ({
        name: file.name,
        paths: claims.paths,
      }),
    }),
    ticket: p.route({
      accept: ["image/png"],
      authorize: ({ input }) => ({ ticketId: input.ticketId }),
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ ticketId: Schema.String })
      ),
      maxFiles: 10,
      onUploaded: ({ claims }) => ({ ticketId: claims.ticketId }),
    }),
  });
};

const run = <Args extends readonly unknown[], A>(
  call: (...args: Args) => Promise<A>,
  ...args: Args
): Effect.Effect<A> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the client's Promise to Effect
    () => call(...args)
  );

const setup = (user: string | null = "u1") => {
  const router = build();
  const requests: string[] = [];

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the injected fetch only hands router.fetch's Promise to the client
  const fetch = (request: Request) =>
    router.fetch(request, { context: () => ({ user }) }).then((response) => {
      requests.push(
        `${request.method} ${new URL(request.url).search} ${response.status}`
      );

      return response;
    });

  vi.stubGlobal("fetch", fetch);

  return {
    fetch,
    requests,
    router,
    upload: createClient<typeof router>({ url: endpoint }),
  };
};

describe("upload.<route>.upload", () => {
  it.effect(
    "uploads a file and resolves with the typed result, revalidating the config by ETag",
    () =>
      Effect.gen(function* uploadOnce() {
        const { requests, upload } = setup();
        const progress: Progress[] = [];

        const first = yield* run(upload.avatar.upload, [pngFile()], {
          onProgress: (event) => {
            progress.push(event);
          },
        });

        expectTypeOf(first.completed[0]?.result).toEqualTypeOf<
          { avatarKey: string; userId: string } | undefined
        >();

        expect(first.error).toBeNull();
        expect(first.failed).toStrictEqual([]);
        expect(first.rejections).toStrictEqual([]);
        expect(first.completed).toHaveLength(1);
        expect(first.completed[0]).toMatchObject({
          meta: {},
          name: "me.png",
          preview: null,
          relativePath: null,
          size: 12,
          status: "complete",
          type: "image/png",
          url: `/files/${first.completed[0]?.key ?? ""}`,
        });
        expect(first.completed[0]?.result).toStrictEqual({
          avatarKey: first.completed[0]?.key,
          userId: "u1",
        });
        expect(first.completed[0]?.ref).toMatch(/^ref\./u);
        expect(progress.at(-1)).toMatchObject({
          loaded: 12,
          percent: 100,
          total: 12,
        });

        const second = yield* run(upload.avatar.upload, [pngFile()]);

        expect(second.completed).toHaveLength(1);
        expect(requests).toStrictEqual([
          "GET  200",
          "POST ?route=avatar 200",
          "PUT ?route=avatar 200",
          "GET  304",
          "POST ?route=avatar 200",
          "PUT ?route=avatar 200",
        ]);
      })
  );

  it.effect(
    "rejects a file over the route limit with reason size before any POST or PUT",
    () =>
      Effect.gen(function* uploadTooLarge() {
        const { requests, upload } = setup();
        const big = pngFile("big.png", new Uint8Array(1001).fill(1));

        const result = yield* run(upload.avatar.upload, [big]);

        expect(result).toStrictEqual({
          completed: [],
          error: null,
          failed: [],
          rejections: [
            {
              file: big,
              id: "file-0",
              maxSize: 1000,
              message: "big.png is 1001 bytes, over the limit of 1000 bytes.",
              reason: "size",
              size: 1001,
            },
          ],
        });
        expect(requests).toStrictEqual(["GET  200"]);
      })
  );

  it.effect(
    "puts a forbidden authorize in the batch error with formatError data",
    () =>
      Effect.gen(function* uploadSignedOut() {
        const { requests, upload } = setup(null);

        const result = yield* run(upload.avatar.upload, [pngFile()]);

        expect(result).toStrictEqual({
          completed: [],
          error: {
            code: "forbidden",
            data: { message: "forbidden: Sign in to change your avatar" },
            message: "Sign in to change your avatar",
            retryable: false,
          },
          failed: [],
          rejections: [],
        });
        expect(requests).toStrictEqual(["GET  200", "POST ?route=avatar 403"]);
      })
  );

  it.effect("fails only the file whose bytes are not its declared type", () =>
    Effect.gen(function* uploadMixed() {
      const { upload } = setup();

      const result = yield* run(
        upload.ticket.upload,
        [pngFile("ok.png"), pngFile("fake.png", jpeg)],
        {
          input: { ticketId: "t-7" },
        }
      );

      expect(result.error).toBeNull();
      expect(result.completed.map((file) => file.result)).toStrictEqual([
        { ticketId: "t-7" },
      ]);
      expect(result.failed).toMatchObject([
        {
          attempts: 1,
          error: { code: "invalid_type", retryable: false },
          name: "fake.png",
          status: "failed",
        },
      ]);
    })
  );

  it.effect(
    "takes a DroppedFile next to a File and sends its relativePath to authorize",
    () =>
      Effect.gen(function* uploadDropped() {
        const { upload } = setup();

        const result = yield* run(upload.folder.upload, [
          { file: pngFile("a.png"), relativePath: "trip/day-1/a.png" },
          pngFile("b.png"),
        ]);

        expect(result.error).toBeNull();
        expect(
          result.completed.map(({ relativePath, result: uploaded }) => [
            relativePath,
            uploaded,
          ])
        ).toStrictEqual([
          [
            "trip/day-1/a.png",
            { name: "a.png", paths: ["trip/day-1/a.png", null] },
          ],
          [null, { name: "b.png", paths: ["trip/day-1/a.png", null] }],
        ]);
      })
  );

  it.effect(
    "rejects with the caller's AbortError when the signal aborts mid-PUT",
    () =>
      Effect.gen(function* uploadAborted() {
        const { fetch, router } = setup();
        const controller = new AbortController();

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch only hands the router's Promise on
        vi.stubGlobal("fetch", (request: Request) => {
          if (request.method === "PUT") {
            controller.abort();
          }

          return fetch(request);
        });

        const upload = createClient<typeof router>({ url: endpoint });

        const exit = yield* Effect.exit(
          run(upload.avatar.upload, [pngFile()], { signal: controller.signal })
        );

        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          name: "AbortError",
        });
      })
  );

  it.effect(
    "cancels the PUT response body when the signal aborts while it arrives",
    () =>
      Effect.gen(function* uploadAbortedMidBody() {
        const { fetch, router } = setup();
        const controller = new AbortController();
        const cancelled: unknown[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch only hands the router's Promise on
        vi.stubGlobal("fetch", (request: Request) =>
          request.method === "PUT"
            ? Promise.resolve(
                new Response(
                  new ReadableStream<Uint8Array>({
                    cancel: (reason) => {
                      cancelled.push(reason);
                    },
                    pull: () => {
                      controller.abort();
                    },
                    start: (body) => {
                      body.enqueue(new TextEncoder().encode("{"));
                    },
                  }),
                  { status: 200 }
                )
              )
            : fetch(request)
        );

        const upload = createClient<typeof router>({ url: endpoint });

        const exit = yield* Effect.exit(
          run(upload.avatar.upload, [pngFile()], { signal: controller.signal })
        );

        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          name: "AbortError",
        });
        expect(cancelled).toHaveLength(1);
      })
  );

  it.effect(
    "puts an unreadable upload target in the batch error as a server error",
    () =>
      Effect.gen(function* uploadToBrokenTarget() {
        const { fetch, router } = setup();

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch only hands the router's Promise on
        vi.stubGlobal("fetch", (request: Request) =>
          request.method === "POST"
            ? fetch(request)
                .then(
                  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this callback only chains the body's Promise
                  (response) => response.text()
                )
                .then(
                  (text) =>
                    new Response(
                      text.replace(/"url":"[^"]*"/u, '"url":"http://["'),
                      {
                        status: 200,
                      }
                    )
                )
            : fetch(request)
        );

        const upload = createClient<typeof router>({ url: endpoint });

        const result = yield* run(upload.avatar.upload, [pngFile()]);

        expect(result).toStrictEqual({
          completed: [],
          error: {
            code: "server",
            message:
              'The upload endpoint authorized an upload target puppy cannot read: "http://[". Check that the url points at the puppy router.',
            retryable: false,
          },
          failed: [],
          rejections: [],
        });
      })
  );

  it.live(
    "reports upload progress through XMLHttpRequest when the platform has one",
    () =>
      Effect.gen(function* uploadWithXhr() {
        const { fetch, router } = setup();
        const progress: number[] = [];
        const loads: (() => void)[] = [];

        class FakeXhr {
          status = 0;
          responseText = "";
          withCredentials = false;
          readonly responseHeaders = "";
          readonly listeners = new Map<string, (loaded: number) => void>();
          readonly headers = new Headers();
          readonly upload = {
            addEventListener: (
              type: "progress",
              listener: (event: { readonly loaded: number }) => void
            ) => {
              this.listeners.set(type, (loaded) => {
                listener({ loaded });
              });
            },
          };
          url = "";

          addEventListener(type: string, listener: () => void) {
            this.listeners.set(type, listener);
          }

          open(_method: string, url: string) {
            this.url = url;
          }

          setRequestHeader(name: string, value: string) {
            this.headers.set(name, value);
          }

          getAllResponseHeaders() {
            return this.responseHeaders;
          }

          send(body: Blob) {
            const request = new Request(this.url, {
              body,
              headers: this.headers,
              method: "PUT",
            });

            void fetch(request)
              .then(
                // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the fake hands the body's Promise to the chain like a browser's XHR
                (response) => {
                  this.status = response.status;

                  return response.text();
                }
              )
              .then((text) => {
                this.responseText = text;
                this.listeners.get("progress")?.(body.size / 2);
                loads.push(() => this.listeners.get("load")?.(0));
              });
          }

          abort() {
            this.listeners.clear();
          }
        }

        vi.stubGlobal("XMLHttpRequest", FakeXhr);
        vi.stubGlobal("fetch", fetch);

        const uploading = yield* Effect.forkChild(
          run(
            createClient<typeof router>({ url: endpoint }).avatar.upload,
            [pngFile()],
            {
              onProgress: ({ percent }) => {
                progress.push(percent);
              },
            }
          ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())))
        );

        yield* Effect.repeat(Effect.sleep("5 millis"), {
          until: () => progress.length === 1,
        });
        loads[0]?.();

        const result = yield* Fiber.join(uploading);

        expect(result.completed).toHaveLength(1);
        expect(progress).toStrictEqual([50, 100]);
      })
  );

  it.effect(
    "sends the headers option, read per request, on the config GET and the authorize POST but never on the PUT",
    () =>
      Effect.gen(function* uploadWithHeaders() {
        const { fetch, router } = setup();
        const seen: string[] = [];
        let issued = 0;

        vi.stubGlobal(
          "fetch",
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this fetch only hands the router's Promise on
          (request: Request) => {
            seen.push(
              `${request.method} ${request.headers.get("authorization") ?? "none"} ${request.headers.get("content-type") ?? "none"}`
            );

            return fetch(request);
          }
        );

        const upload = createClient<typeof router>({
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the test proves the headers option may answer with a Promise
          headers: () => {
            issued += 1;

            return Promise.resolve({
              authorization: `Bearer t${issued}`,
              "content-type": "text/plain",
            });
          },
          url: endpoint,
        });

        const result = yield* run(upload.avatar.upload, [pngFile()]);

        expect(result.error).toBeNull();
        expect(result.completed).toHaveLength(1);
        expect(seen).toStrictEqual([
          "GET Bearer t1 text/plain",
          "POST Bearer t2 application/json",
          "PUT none none",
        ]);
      })
  );

  it.effect(
    "puts a headers option that throws in the batch error and sends nothing",
    () =>
      Effect.gen(function* uploadWithBrokenHeaders() {
        const { requests, router } = setup();

        const upload = createClient<typeof router>({
          headers: () => {
            throw new Error("the token store is down");
          },
          url: endpoint,
        });

        const result = yield* run(upload.avatar.upload, [pngFile()]);

        expect(result).toStrictEqual({
          completed: [],
          error: {
            code: "server",
            message:
              "puppy/client could not build request headers from the headers option of createClient: the token store is down. Return an object of header names to string values.",
            retryable: false,
          },
          failed: [],
          rejections: [],
        });
        expect(requests).toStrictEqual([]);
      })
  );
});
