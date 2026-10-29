import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import { createClient } from "puppy/client";
import type { CanceledFile, Uploader, UploaderSnapshot } from "puppy/client";
import { createPuppy, PuppyError, routeConfig } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { expectTypeOf, vi } from "vitest";

import type { Json } from "#protocol";

import type { UploadFailure } from "../../src/client/failure.js";
import { networkFailure } from "../../src/client/failure.js";
import { defaultMessages } from "../../src/client/lifecycle.js";
import type { JsonMeta } from "../../src/client/requests.js";
import { puppyStrategy } from "../../src/client/requests.js";
import type { StoreOptions } from "../../src/client/store.js";
import { openUploader } from "../../src/client/store.js";
import type {
  Reply,
  TransportPort,
  Upload,
} from "../../src/client/transport.js";
import { transportFor } from "../../src/client/transport.js";
import { endpoint, jpeg, png, pngFile, secret } from "./fixtures.js";

interface Context {
  readonly user: string | null;
}

const build = (uploaded: string[]) => {
  const p = createPuppy<Context>({ secret, storage: memoryStorage() });

  return p.router({
    avatar: p.route({
      accept: ["image/png"],
      authorize: () => ({}),
      maxSize: "1KB",
      onUploaded: ({ file }) => {
        uploaded.push(file.name);

        return { name: file.name };
      },
    }),
    gallery: p.route({
      accept: ["image/png"],
      authorize: ({ context }) => {
        if (context.user === null) {
          throw new PuppyError("forbidden", "Sign in to add photos");
        }

        return {};
      },
      maxFiles: 3,
      maxSize: "1KB",
      meta: Schema.toStandardSchemaV1(
        Schema.Struct({ caption: Schema.optional(Schema.String) })
      ),
      onUploaded: ({ file }) => {
        uploaded.push(file.name);

        return { caption: file.meta.caption ?? null };
      },
    }),
  });
};

type Intercept = (
  request: Request,
  forward: (request: Request) => Promise<Response>
) => Promise<Response>;

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the default intercept only hands the router's Promise on
const passThrough: Intercept = (request, forward) => forward(request);

const setup = (user: string | null = "u1", intercept = passThrough) => {
  const uploaded: string[] = [];
  const router = build(uploaded);
  const requests: string[] = [];

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the injected fetch only hands router.fetch's Promise to the client
  const forward = (request: Request) =>
    router.fetch(request, { context: () => ({ user }) }).then((response) => {
      requests.push(`${request.method} ${response.status}`);

      return response;
    });

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the injected fetch only hands the intercept's Promise to the client
  const fetch = (request: Request) => intercept(request, forward);

  vi.stubGlobal("fetch", fetch);

  return {
    fetch,
    requests,
    router,
    upload: createClient<typeof router>({
      messages: {
        size: ({ file, maxSize }) =>
          `${file.name} is too big. Pick a photo under ${maxSize / 1000} KB.`,
      },
      url: endpoint,
    }),
    uploaded,
  };
};

const run = <A>(call: () => Promise<A>): Effect.Effect<A> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the uploader's Promise to Effect
    () => call()
  );

const until = <R, M>(
  uploader: Uploader<R, M>,
  ready: (snapshot: UploaderSnapshot<R, M>) => boolean
) =>
  Effect.gen(function* waitForSnapshot() {
    const reached = yield* Deferred.make<UploaderSnapshot<R, M>>();

    const check = (snapshot: UploaderSnapshot<R, M>) => {
      if (ready(snapshot)) {
        Deferred.doneUnsafe(reached, Effect.succeed(snapshot));
      }
    };

    const stop = uploader.subscribe(check);

    check(uploader.getSnapshot());

    return yield* Deferred.await(reached).pipe(
      Effect.ensuring(Effect.sync(stop))
    );
  });

const poll = (ready: () => boolean) =>
  Effect.repeat(Effect.yieldNow, { until: () => ready() });

// oxlint-disable promise/avoid-new -- a PUT that stays in flight until the client aborts it needs a Promise settled by the abort signal
// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the held PUT is a bare Promise
const heldUntilAborted = (signal: AbortSignal): Promise<Response> =>
  // @effect-diagnostics-next-line newPromise:off -- the held PUT settles only from the request's abort signal
  new Promise((_resolve, reject) => {
    signal.addEventListener(
      "abort",
      () => {
        reject(new Error("The client aborted the PUT"));
      },
      { once: true }
    );
  });

const gate = <A>() => {
  const opened: ((value: A) => void)[] = [];

  // @effect-diagnostics-next-line newPromise:off -- a transform the test releases by hand needs a Promise it resolves later
  const promise = new Promise<A>((resolve) => {
    opened.push(resolve);
  });

  return {
    open: (value: A) => {
      for (const resolve of opened) {
        resolve(value);
      }
    },
    promise,
  };
};
// oxlint-enable promise/avoid-new

const quiet = Effect.repeat(Effect.yieldNow, { times: 20 });

const grantOne = (request: Request) =>
  Effect.succeed<Reply>({
    headers: new Headers(),
    status: 200,
    text: JSON.stringify(
      request.method === "GET"
        ? {
            gallery: {
              accept: [{ maxSize: 10_000, pattern: "image/png" }],
              inputRequired: false,
              maxFiles: 1,
            },
          }
        : {
            files: [
              {
                id: "server-1",
                target: { kind: "handler", method: "PUT", url: endpoint },
                token: "token",
              },
            ],
          }
    ),
  });

const storeOptions = (
  route: string,
  transport: TransportPort
): StoreOptions<Json, JsonMeta, Json | undefined, "verified"> => ({
  attempts: 3,
  autoUpload: false,
  concurrency: 3,
  ids: Ref.makeUnsafe(0),
  input: constUndefined,
  messages: defaultMessages,
  metaOf: () => ({}),
  strategy: puppyStrategy({
    attempts: 3,
    cache: Ref.makeUnsafe(Option.none()),
    config: undefined,
    headers: undefined,
    route,
    transport,
    url: endpoint,
  }),
  transforms: [],
});

describe("upload.<route>.uploader", () => {
  it.effect(
    "walks three files through idle, queued, uploading and complete while status reads busy then done",
    () =>
      Effect.gen(function* uploadThree() {
        const { requests, upload } = setup();
        const uploader = upload.gallery.uploader();
        const transitions = new Map<string, string[]>();
        const statuses: string[] = [];

        uploader.subscribe(({ files, status }) => {
          if (statuses.at(-1) !== status) {
            statuses.push(status);
          }

          for (const file of files) {
            const seen = transitions.get(file.name) ?? [];

            if (seen.at(-1) !== file.status) {
              transitions.set(file.name, [...seen, file.status]);
            }
          }
        });

        uploader.add([pngFile("a.png"), pngFile("b.png"), pngFile("c.png")]);

        const added = yield* until(uploader, ({ files }) => files.length === 3);

        expect(uploader.getSnapshot()).toBe(added);

        const result = yield* run(uploader.upload);

        expectTypeOf(result.completed[0]?.result).toEqualTypeOf<
          { caption: string | null } | undefined
        >();

        const lifecycle = ["idle", "queued", "uploading", "complete"];

        expect(Object.fromEntries(transitions)).toStrictEqual({
          "a.png": lifecycle,
          "b.png": lifecycle,
          "c.png": lifecycle,
        });
        expect(statuses).toStrictEqual(["idle", "busy", "complete"]);
        expect(result.completed.map((file) => file.result)).toStrictEqual([
          { caption: null },
          { caption: null },
          { caption: null },
        ]);
        expect(uploader.getSnapshot().refs).toStrictEqual(
          result.completed.map((file) => file.ref)
        );
        expect(uploader.getSnapshot().progress).toMatchObject({
          loaded: 36,
          percent: 100,
          total: 36,
        });
        expect(requests).toStrictEqual([
          "GET 200",
          "POST 200",
          "PUT 200",
          "PUT 200",
          "PUT 200",
        ]);
      })
  );

  it.effect(
    "uploads files added just before upload() while the config is still loading",
    () =>
      Effect.gen(function* addThenUpload() {
        const { upload } = setup();
        const uploader = upload.gallery.uploader();

        uploader.add([pngFile("a.png"), pngFile("b.png")]);

        const result = yield* run(uploader.upload);

        expect(result.completed.map((file) => file.name)).toStrictEqual([
          "a.png",
          "b.png",
        ]);
      })
  );

  it.effect(
    "replaces the previous rejections on each add and carries the custom size message",
    () =>
      Effect.gen(function* rejectFiles() {
        const { upload } = setup();
        const uploader = upload.gallery.uploader();
        const big = pngFile("big.png", new Uint8Array(1001).fill(1));
        const pdf = new File([png], "notes.pdf", { type: "application/pdf" });

        uploader.add([big, pdf]);

        const first = yield* until(
          uploader,
          ({ rejections }) => rejections.length === 2
        );

        expect(first.rejections).toStrictEqual([
          {
            file: big,
            id: "file-0",
            maxSize: 1000,
            message: "big.png is too big. Pick a photo under 1 KB.",
            reason: "size",
            size: 1001,
          },
          {
            accept: ["image/png"],
            file: pdf,
            id: "file-1",
            message:
              "notes.pdf is not an accepted type. Accepted types: image/png.",
            reason: "type",
          },
        ]);

        const four = [1, 2, 3, 4].map((n) => pngFile(`${n}.png`));

        uploader.add(four);

        const second = yield* until(
          uploader,
          ({ files }) => files.length === 3
        );

        expect(second.files.map((file) => file.name)).toStrictEqual([
          "1.png",
          "2.png",
          "3.png",
        ]);
        expect(second.rejections).toStrictEqual([
          {
            file: four[3],
            id: "file-5",
            maxFiles: 3,
            message: "4.png was left out. This upload takes at most 3 files.",
            reason: "count",
          },
        ]);
      })
  );

  it.effect(
    "dismisses one rejection by id, and every rejection without one",
    () =>
      Effect.gen(function* dismissRejections() {
        const { upload } = setup();
        const uploader = upload.gallery.uploader();

        const names = () =>
          uploader.getSnapshot().rejections.map(({ file }) => file.name);

        uploader.add([
          pngFile("big.png", new Uint8Array(1001).fill(1)),
          new File([png], "notes.pdf", { type: "application/pdf" }),
          new File([png], "slides.pdf", { type: "application/pdf" }),
        ]);
        yield* until(uploader, ({ rejections }) => rejections.length === 3);

        uploader.dismissRejection("file-1");
        const afterOne = names();

        uploader.dismissRejection("file-9");
        const afterUnknown = names();

        uploader.dismissRejection();

        expect([afterOne, afterUnknown, names()]).toStrictEqual([
          ["big.png", "slides.pdf"],
          ["big.png", "slides.pdf"],
          [],
        ]);
      })
  );

  it.effect(
    "replaces the current file when maxFiles is 1, with no count rejection",
    () =>
      Effect.gen(function* replaceAvatar() {
        const { upload } = setup();
        const avatar = upload.avatar.uploader({ autoUpload: true });

        avatar.add([pngFile("first.png")]);

        yield* until(avatar, ({ status }) => status === "complete");

        avatar.add([pngFile("second.png")]);

        const replaced = yield* until(
          avatar,
          ({ files, status }) =>
            files[0]?.name === "second.png" && status === "complete"
        );

        expect(
          replaced.files.map(({ name, status }) => ({ name, status }))
        ).toStrictEqual([{ name: "second.png", status: "complete" }]);
        expect(replaced.rejections).toStrictEqual([]);
        expect(replaced.refs).toHaveLength(1);
      })
  );

  it.effect(
    "tells the developer to export PUT when the host answers the PUT with a bare 405",
    () =>
      Effect.gen(function* missingPut() {
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with a Promise like fetch
        const { requests, upload } = setup("u1", (request, forward) =>
          request.method === "PUT"
            ? Promise.resolve(
                new Response("Method Not Allowed", { status: 405 })
              )
            : forward(request)
        );

        const uploader = upload.gallery.uploader();

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        expect(result.failed).toMatchObject([
          {
            attempts: 1,
            error: {
              code: "server",
              message:
                "The upload endpoint answered the PUT with 405 without a puppy error body, so the PUT never reached puppy. Export PUT from the route handler, as in export const { GET, POST, PUT } = toNextHandler(uploadRouter), and make sure the host routes PUT requests to puppy.",
              retryable: false,
            },
            name: "a.png",
          },
        ]);
        expect(requests).toStrictEqual(["GET 200", "POST 200"]);
      })
  );

  it.effect(
    "fails a file the server refuses as invalid_type without retrying",
    () =>
      Effect.gen(function* refuseFake() {
        const { requests, upload } = setup();
        const uploader = upload.gallery.uploader();

        uploader.add([pngFile("fake.png", jpeg)]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        expect(result.failed).toMatchObject([
          {
            attempts: 1,
            error: { code: "invalid_type", retryable: false },
            name: "fake.png",
            status: "failed",
          },
        ]);
        expect(requests).toStrictEqual(["GET 200", "POST 200", "PUT 415"]);
      })
  );

  it.effect(
    "retries a PUT that lost the network after the backoff and completes",
    () =>
      Effect.gen(function* retryDropped() {
        let dropped = false;

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
        const { fetch, requests } = setup("u1", (request, forward) => {
          if (request.method === "PUT" && !dropped) {
            dropped = true;
            requests.push("PUT network");

            return Promise.reject(new TypeError("fetch failed"));
          }

          return forward(request);
        });

        const uploader = yield* openUploader(
          storeOptions("gallery", transportFor(fetch))
        );

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => dropped);

        expect(uploader.getSnapshot().files[0]?.status).toBe("uploading");

        yield* Effect.repeat(TestClock.adjust("250 millis"), {
          until: () => uploader.getSnapshot().status === "complete",
        });

        const result = yield* Fiber.join(done);

        expect(result.completed.map((file) => file.name)).toStrictEqual([
          "a.png",
        ]);
        expect(requests).toStrictEqual([
          "GET 200",
          "POST 200",
          "PUT network",
          "PUT 200",
        ]);
      })
  );

  it.effect("cancels one file mid-upload and aborts its PUT", () =>
    Effect.gen(function* cancelOne() {
      const signals: AbortSignal[] = [];

      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
      const { upload, uploaded } = setup("u1", (request, forward) => {
        if (request.method === "PUT" && signals.length === 0) {
          signals.push(request.signal);

          return heldUntilAborted(request.signal);
        }

        return forward(request);
      });

      const uploader = upload.gallery.uploader({ concurrency: 1 });

      uploader.add([pngFile("held.png"), pngFile("next.png")]);
      yield* until(uploader, ({ files }) => files.length === 2);

      const done = yield* Effect.forkChild(run(uploader.upload));

      yield* poll(() => signals.length === 1);
      uploader.cancel(uploader.getSnapshot().files[0]?.id);

      const result = yield* Fiber.join(done);

      expect(
        uploader
          .getSnapshot()
          .files.map(({ name, status }) => ({ name, status }))
      ).toStrictEqual([
        { name: "held.png", status: "canceled" },
        { name: "next.png", status: "complete" },
      ]);
      expect(result.completed.map((file) => file.name)).toStrictEqual([
        "next.png",
      ]);
      expect(signals.map((signal) => signal.aborted)).toStrictEqual([true]);
      expect(uploaded).toStrictEqual(["next.png"]);
    })
  );

  it.effect(
    "reports complete once every file finished, canceled and failed ones included, and idle again on the next add",
    () =>
      Effect.gen(function* settleMixed() {
        const signals: AbortSignal[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
        const { upload } = setup("u1", (request, forward) => {
          if (request.method === "PUT" && signals.length === 0) {
            signals.push(request.signal);

            return heldUntilAborted(request.signal);
          }

          return forward(request);
        });

        const uploader = upload.gallery.uploader({ concurrency: 1 });

        uploader.add([
          pngFile("held.png"),
          pngFile("fake.png", jpeg),
          pngFile("next.png"),
        ]);
        yield* until(uploader, ({ files }) => files.length === 3);

        const done = yield* Effect.forkChild(run(uploader.upload));

        yield* poll(() => signals.length === 1);
        const busy = uploader.getSnapshot().status;

        uploader.cancel(uploader.getSnapshot().files[0]?.id);
        yield* Fiber.join(done);

        const settled = uploader.getSnapshot();

        const canceled = settled.files.flatMap((file) =>
          file.status === "canceled" ? [file] : []
        );

        expectTypeOf(canceled).toEqualTypeOf<
          CanceledFile<{ readonly caption?: string | undefined }>[]
        >();

        uploader.remove(canceled[0]?.id ?? "");
        uploader.add([pngFile("late.png")]);

        const again = yield* until(
          uploader,
          ({ files }) => files.at(-1)?.name === "late.png"
        );

        expect([
          busy,
          settled.status,
          settled.files.map(({ name, status }) => [name, status]),
          canceled.map(({ name }) => name),
          again.status,
        ]).toStrictEqual([
          "busy",
          "complete",
          [
            ["held.png", "canceled"],
            ["fake.png", "failed"],
            ["next.png", "complete"],
          ],
          ["held.png"],
          "idle",
        ]);
      })
  );

  it.effect(
    "destroy aborts in-flight PUTs, leaves upload() pending and stops emitting",
    () =>
      Effect.gen(function* destroyMidUpload() {
        const signals: AbortSignal[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
        const { upload } = setup("u1", (request, forward) => {
          if (request.method === "PUT") {
            signals.push(request.signal);

            return heldUntilAborted(request.signal);
          }

          return forward(request);
        });

        const uploader = upload.gallery.uploader();
        let emissions = 0;

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* until(uploader, ({ files }) => files.length === 2);

        const done = yield* Effect.forkChild(Effect.exit(run(uploader.upload)));

        yield* poll(() => signals.length === 2);
        uploader.subscribe(() => {
          emissions += 1;
        });

        uploader.destroy();
        uploader.add([pngFile("late.png")]);
        uploader.cancel();

        yield* quiet;
        const later = yield* Effect.forkChild(run(uploader.upload));

        yield* quiet;

        expect([done.pollUnsafe(), later.pollUnsafe()]).toStrictEqual([
          undefined,
          undefined,
        ]);
        expect(signals.map((signal) => signal.aborted)).toStrictEqual([
          true,
          true,
        ]);
        expect(emissions).toBe(0);
        expect(uploader.getSnapshot().files).toHaveLength(2);
      })
  );

  it.effect("emits progress at most once per 100 ms tick", () =>
    Effect.gen(function* throttleProgress() {
      const puts: Upload[] = [];
      const done = yield* Deferred.make<Reply, UploadFailure>();

      const uploader = yield* openUploader(
        storeOptions("gallery", {
          send: grantOne,
          upload: (put) =>
            Effect.sync(() => puts.push(put)).pipe(
              Effect.andThen(Deferred.await(done))
            ),
        })
      );

      const loaded: number[] = [];

      uploader.subscribe(({ files }) => {
        const [file] = files;

        if (
          file?.status === "uploading" &&
          loaded.at(-1) !== file.progress.loaded
        ) {
          loaded.push(file.progress.loaded);
        }
      });

      uploader.add([pngFile("big.png", new Uint8Array(2000))]);
      yield* Effect.forkChild(run(uploader.upload));
      yield* poll(() => puts.length === 1);

      const report = (from: number) => {
        for (let bytes = from; bytes <= from + 900; bytes += 100) {
          puts[0]?.onLoaded(bytes);
        }
      };

      report(100);
      expect(loaded).toStrictEqual([0]);

      yield* TestClock.adjust("100 millis");
      report(1100);
      expect(loaded).toStrictEqual([0, 1000]);

      const halfway = {
        bytesPerSecond: 10_000,
        eta: 0.1,
        loaded: 1000,
        percent: 50,
        total: 2000,
      };

      expect(uploader.getSnapshot()).toMatchObject({
        files: [{ progress: halfway }],
        progress: halfway,
      });

      yield* TestClock.adjust("100 millis");
      yield* TestClock.adjust("100 millis");
      expect(loaded).toStrictEqual([0, 1000, 2000]);
      expect(uploader.getSnapshot().progress).toStrictEqual({
        bytesPerSecond: 10_000,
        eta: 0,
        loaded: 2000,
        percent: 100,
        total: 2000,
      });
    })
  );

  it.effect(
    "checks type and size on the transformed file and fails a throwing transform with code transform",
    () =>
      Effect.gen(function* transformFiles() {
        const { upload } = setup();
        const photo = new File([jpeg], "photo.jpg", { type: "image/jpeg" });
        const statuses: string[] = [];

        const avatar = upload.avatar.uploader({
          transform: () => new Blob([png], { type: "image/png" }),
        });

        avatar.subscribe(({ files }) => {
          const status = files[0]?.status;

          if (status !== undefined && statuses.at(-1) !== status) {
            statuses.push(status);
          }
        });

        avatar.add([photo]);
        yield* until(avatar, ({ files }) => files[0]?.status === "idle");

        const result = yield* run(avatar.upload);

        expect(statuses).toStrictEqual([
          "preparing",
          "idle",
          "queued",
          "uploading",
          "complete",
        ]);
        expect(result.completed).toMatchObject([
          {
            name: "photo.png",
            result: { name: "photo.png" },
            size: 12,
            type: "image/png",
          },
        ]);

        const broken = upload.avatar.uploader({
          transform: () => {
            throw new Error("canvas is not available");
          },
        });

        broken.add([photo]);

        const failed = yield* until(
          broken,
          ({ files }) => files[0]?.status === "failed"
        );

        expect(failed.files[0]).toMatchObject({
          attempts: 0,
          error: {
            code: "transform",
            message:
              "photo.jpg could not be prepared for upload: canvas is not available",
            retryable: false,
          },
          name: "photo.jpg",
        });
      })
  );

  it.effect(
    "runs onBeforeAdd, onBeforeUpload and onFileComplete, and sends setMeta with authorize",
    () =>
      Effect.gen(function* runHooks() {
        const { upload } = setup();
        const completed: string[] = [];

        const uploader = upload.gallery.uploader({
          onBeforeAdd: (file) => (file.name.startsWith(".") ? false : file),
          onBeforeUpload: ({ files }) => (files.length > 1 ? false : undefined),
          onFileComplete: (file) => {
            completed.push(`${file.name} ${JSON.stringify(file.result)}`);
          },
        });

        uploader.add([
          pngFile(".hidden.png"),
          pngFile("a.png"),
          pngFile("b.png"),
        ]);

        const added = yield* until(uploader, ({ files }) => files.length === 2);
        const [first, second] = added.files;

        const declined = yield* run(uploader.upload);

        expect(declined).toStrictEqual({
          completed: [],
          error: null,
          failed: [],
          rejections: [],
        });
        expect(
          uploader.getSnapshot().files.map((file) => file.status)
        ).toStrictEqual(["idle", "idle"]);

        uploader.remove(second?.id ?? "");
        uploader.setMeta(first?.id ?? "", { caption: "Invoice" });

        const result = yield* run(uploader.upload);

        expect(result.completed.map((file) => file.meta)).toStrictEqual([
          { caption: "Invoice" },
        ]);
        expect(completed).toStrictEqual(['a.png {"caption":"Invoice"}']);
      })
  );

  it.effect(
    "returns files to idle with the batch error when authorize refuses",
    () =>
      Effect.gen(function* refuseBatch() {
        const { upload } = setup(null);
        const uploader = upload.gallery.uploader();

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        const error = {
          code: "forbidden",
          data: { message: "Sign in to add photos" },
          message: "Sign in to add photos",
          retryable: false,
        };

        expect(result).toStrictEqual({
          completed: [],
          error,
          failed: [],
          rejections: [],
        });
        expect(uploader.getSnapshot()).toMatchObject({
          error,
          files: [{ name: "a.png", status: "idle" }],
          status: "idle",
        });

        uploader.reset();

        expect(uploader.getSnapshot()).toMatchObject({
          error: null,
          files: [],
          refs: [],
          rejections: [],
          status: "idle",
        });
      })
  );

  it.effect("keeps the relativePath of a folder drop", () =>
    Effect.sync(() => {
      const { router, upload } = setup();

      const uploader = upload.gallery.uploader({
        config: routeConfig(router).gallery,
      });

      uploader.add([
        { file: pngFile("a.png"), relativePath: "trip/day-1/a.png" },
        pngFile("b.png"),
      ]);

      expect(
        uploader
          .getSnapshot()
          .files.map(({ name, relativePath }) => [name, relativePath])
      ).toStrictEqual([
        ["a.png", "trip/day-1/a.png"],
        ["b.png", null],
      ]);
    })
  );

  it.effect(
    "lists sourceAccept as the picker's accept, else the route config's patterns once they load",
    () =>
      Effect.gen(function* pickerAccept() {
        const { upload } = setup();
        const fromConfig = upload.gallery.uploader();

        const fromSource = upload.gallery.uploader({
          sourceAccept: ["image/png", "image/heic"],
        });

        const before = [
          fromConfig.getSnapshot().accept,
          fromSource.getSnapshot().accept,
        ];

        const loaded = yield* until(
          fromConfig,
          ({ config }) => config !== null
        );

        const loadedSource = yield* until(
          fromSource,
          ({ config }) => config !== null
        );

        expect([before, [loaded.accept, loadedSource.accept]]).toStrictEqual([
          [[], ["image/png", "image/heic"]],
          [["image/png"], ["image/png", "image/heic"]],
        ]);
      })
  );

  it.effect("uses the config passed from routeConfig without fetching it", () =>
    Effect.gen(function* useServerConfig() {
      const { requests, router, upload } = setup();

      const uploader = upload.gallery.uploader({
        config: routeConfig(router).gallery,
      });

      expect(uploader.getSnapshot().config).toStrictEqual(
        routeConfig(router).gallery
      );

      uploader.add([pngFile("a.png")]);

      expect(
        uploader.getSnapshot().files.map((file) => file.status)
      ).toStrictEqual(["idle"]);

      yield* run(uploader.upload);

      expect(requests).toStrictEqual(["POST 200", "PUT 200"]);
    })
  );

  it.effect(
    "sends nothing and keeps the clean initial snapshot until the first subscribe, then shows the route config",
    () =>
      Effect.gen(function* serverRender() {
        const sent: string[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
        const { requests, router, upload } = setup("u1", (request, forward) => {
          sent.push(request.method);

          return forward(request);
        });

        const relative = createClient<typeof router>().gallery.uploader();
        const uploader = upload.gallery.uploader();
        const rendered = uploader.getSnapshot();

        yield* quiet;

        const clean = {
          accept: [],
          config: null,
          error: null,
          files: [],
          progress: {
            bytesPerSecond: 0,
            eta: null,
            loaded: 0,
            percent: 0,
            total: 0,
          },
          refs: [],
          rejections: [],
          status: "idle",
        };

        expect(relative.getSnapshot()).toStrictEqual(clean);
        expect(rendered).toStrictEqual(clean);
        expect(uploader.getSnapshot()).toBe(rendered);
        expect(sent).toStrictEqual([]);

        const loaded = yield* until(uploader, ({ config }) => config !== null);

        expect(loaded.config).toStrictEqual(routeConfig(router).gallery);
        expect(requests).toStrictEqual(["GET 200"]);
      })
  );

  it.effect(
    "aborts the authorize POST and settles upload() when cancel, remove or reset empties the batch",
    () =>
      Effect.gen(function* emptyBatch() {
        const commands = {
          cancel: (uploader: Uploader<unknown, unknown>, id: string) => {
            uploader.cancel(id);
          },
          remove: (uploader: Uploader<unknown, unknown>, id: string) => {
            uploader.remove(id);
          },
          reset: (uploader: Uploader<unknown, unknown>) => {
            uploader.reset();
          },
        };

        const outcomes: unknown[] = [];

        for (const [name, command] of Object.entries(commands)) {
          const signals: AbortSignal[] = [];

          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
          const { upload } = setup("u1", (request, forward) => {
            if (request.method === "POST") {
              signals.push(request.signal);

              return heldUntilAborted(request.signal);
            }

            return forward(request);
          });

          const uploader = upload.gallery.uploader();

          uploader.add([pngFile("a.png")]);

          const added = yield* until(
            uploader,
            ({ files }) => files.length === 1
          );

          const done = yield* Effect.forkChild(run(uploader.upload));

          yield* poll(() => signals.length === 1);
          command(uploader, added.files[0]?.id ?? "");

          const result = yield* Fiber.join(done);

          outcomes.push({
            aborted: signals.map((signal) => signal.aborted),
            command: name,
            files: uploader.getSnapshot().files.map((file) => file.status),
            result,
          });
        }

        const settled = {
          completed: [],
          error: null,
          failed: [],
          rejections: [],
        };

        expect(outcomes).toStrictEqual([
          {
            aborted: [true],
            command: "cancel",
            files: ["canceled"],
            result: settled,
          },
          { aborted: [true], command: "remove", files: [], result: settled },
          { aborted: [true], command: "reset", files: [], result: settled },
        ]);
      })
  );

  it.effect(
    "drops a file added while the config loads or backs off when cancel, reset or destroy runs, stops that GET and settles upload() without the config unless destroyed",
    () =>
      Effect.gen(function* clearBeforeConfig() {
        const outcomes: unknown[] = [];

        for (const stage of ["held", "backoff"] as const) {
          for (const command of ["cancel", "reset", "destroy"] as const) {
            const sent: string[] = [];
            const signals: AbortSignal[] = [];
            const config = gate<null>();

            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the intercept answers with fetch's Promise
            const { upload, uploaded } = setup("u1", (request, forward) => {
              sent.push(request.method);

              if (request.method === "GET" && signals.length === 0) {
                signals.push(request.signal);

                return stage === "held"
                  ? config.promise.then(
                      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the held GET hands fetch's Promise on once the gate opens
                      () => forward(request)
                    )
                  : Promise.resolve(new Response("down", { status: 503 }));
              }

              return forward(request);
            });

            const uploader = upload.gallery.uploader({ autoUpload: true });

            uploader.add([pngFile("early.png")]);

            const early = yield* Effect.forkChild(run(uploader.upload));

            yield* poll(() => signals.length === 1);
            yield* quiet;
            uploader[command]();
            yield* quiet;

            const settledEarly = early.pollUnsafe();

            yield* TestClock.adjust("5 seconds");
            config.open(null);
            uploader.add([pngFile("late.png")]);

            const lateFiber = yield* Effect.forkChild(run(uploader.upload));

            yield* Effect.repeat(Effect.yieldNow, {
              until: () =>
                lateFiber.pollUnsafe() !== undefined || command === "destroy",
            });
            yield* quiet;
            const late = lateFiber.pollUnsafe();

            const outcomeOf = (exit: typeof settledEarly) => {
              if (exit === undefined) {
                return "pending";
              }

              if (Exit.isSuccess(exit)) {
                return exit.value.completed.map((file) => file.name);
              }

              const failure = Cause.squash(exit.cause);

              return Predicate.hasProperty(failure, "name")
                ? failure.name
                : failure;
            };

            outcomes.push({
              aborted: signals.map((signal) => signal.aborted),
              command,
              early: outcomeOf(settledEarly),
              files: uploader
                .getSnapshot()
                .files.map(({ name, status }) => ({ name, status })),
              late: outcomeOf(late),
              sent,
              stage,
              uploaded,
            });
          }
        }

        const kept = {
          early: [],
          files: [{ name: "late.png", status: "complete" }],
          late: ["late.png"],
          sent: ["GET", "GET", "POST", "PUT"],
          uploaded: ["late.png"],
        };

        const destroyed = {
          command: "destroy",
          early: "pending",
          files: [],
          late: "pending",
          sent: ["GET"],
          uploaded: [],
        };

        expect(outcomes).toStrictEqual([
          { ...kept, aborted: [true], command: "cancel", stage: "held" },
          { ...kept, aborted: [true], command: "reset", stage: "held" },
          { ...destroyed, aborted: [true], stage: "held" },
          { ...kept, aborted: [false], command: "cancel", stage: "backoff" },
          { ...kept, aborted: [false], command: "reset", stage: "backoff" },
          { ...destroyed, aborted: [false], stage: "backoff" },
        ]);
      })
  );

  it.effect(
    "sends no POST and calls no onBeforeUpload for a batch a listener cancels as it is queued, or a retry() with nothing failed",
    () =>
      Effect.gen(function* cancelQueued() {
        const { requests, router, upload } = setup();
        const hooked: number[] = [];

        const uploader = upload.gallery.uploader({
          config: routeConfig(router).gallery,
          onBeforeUpload: ({ files }) => {
            hooked.push(files.length);
          },
        });

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "queued") {
            uploader.cancel(file.id);
          }
        });

        uploader.add([pngFile("a.png")]);

        const result = yield* run(uploader.upload);

        uploader.retry();
        yield* quiet;

        expect(result).toStrictEqual({
          completed: [],
          error: null,
          failed: [],
          rejections: [],
        });
        expect(uploader.getSnapshot().files[0]?.status).toBe("canceled");
        expect(hooked).toStrictEqual([]);
        expect(requests).toStrictEqual([]);
      })
  );

  it.effect(
    "stops a notification pass for listeners a listener unsubscribes or destroys",
    () =>
      Effect.gen(function* stopPass() {
        const actions = {
          destroy: (uploader: Uploader<unknown, unknown>) => {
            uploader.destroy();
          },
          unsubscribe: (
            _uploader: Uploader<unknown, unknown>,
            stop: () => void
          ) => {
            stop();
          },
        };

        const delivered: Record<string, number[]> = {};

        for (const [name, act] of Object.entries(actions)) {
          const { router, upload } = setup();

          const uploader = upload.gallery.uploader({
            config: routeConfig(router).gallery,
          });

          const later: number[] = [];
          const stops: (() => void)[] = [];

          uploader.subscribe(({ files }) => {
            if (files.length === 1) {
              act(uploader, () => {
                for (const stop of stops) {
                  stop();
                }
              });
            }
          });

          stops.push(
            uploader.subscribe(({ files }) => {
              later.push(files.length);
            })
          );

          uploader.add([pngFile("a.png")]);
          yield* quiet;
          delivered[name] = later;
        }

        expect(delivered).toStrictEqual({ destroy: [], unsubscribe: [] });
      })
  );

  it.effect(
    "delivers the latest snapshot last to every listener when a listener cancels during a notification",
    () =>
      Effect.gen(function* cancelInListener() {
        const { requests, upload } = setup();
        const uploader = upload.gallery.uploader();
        const statuses: string[] = [];
        let last = uploader.getSnapshot();

        uploader.subscribe(({ files: [file] }) => {
          if (file?.status === "uploading") {
            uploader.cancel(file.id);
          }
        });

        uploader.subscribe((snapshot) => {
          last = snapshot;

          const status = snapshot.files[0]?.status;

          if (status !== undefined && statuses.at(-1) !== status) {
            statuses.push(status);
          }
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);
        yield* run(uploader.upload);

        expect(statuses).toStrictEqual(["idle", "queued", "canceled"]);
        expect(last).toBe(uploader.getSnapshot());
        expect(requests).toStrictEqual(["GET 200", "POST 200"]);
      })
  );

  it.effect(
    "skips a file canceled while an earlier transform runs and still auto-uploads the rest",
    () =>
      Effect.gen(function* cancelWhilePreparing() {
        const { requests, upload } = setup();
        const started: string[] = [];
        const first = gate<File>();

        const uploader = upload.gallery.uploader({
          autoUpload: true,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the transform hands back a gate's Promise
          transform: (file) => {
            started.push(file.name);

            return file.name === "a.png" ? first.promise : gate<File>().promise;
          },
        });

        uploader.add([pngFile("a.png"), pngFile("b.png")]);
        yield* poll(() => started.length === 1);
        uploader.cancel(uploader.getSnapshot().files[1]?.id);
        first.open(pngFile("a.png"));

        const done = yield* until(
          uploader,
          ({ status }) => status === "complete"
        );

        expect(
          done.files.map(({ name, status }) => ({ name, status }))
        ).toStrictEqual([
          { name: "a.png", status: "complete" },
          { name: "b.png", status: "canceled" },
        ]);
        expect(started).toStrictEqual(["a.png"]);
        expect(requests).toStrictEqual(["GET 200", "POST 200", "PUT 200"]);
      })
  );

  it.effect(
    "rethrows a throwing listener's error in a microtask and still notifies the rest and settles upload()",
    () =>
      Effect.gen(function* throwingListener() {
        const thrown: unknown[] = [];
        const scheduled = globalThis.queueMicrotask;

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi
              .spyOn(globalThis, "queueMicrotask")
              .mockImplementation((task) => {
                scheduled(() => {
                  const ran = Result.try(task);

                  if (Result.isFailure(ran)) {
                    thrown.push(ran.failure);
                  }
                });
              })
          ),
          (spy) =>
            Effect.sync(() => {
              spy.mockRestore();
            })
        );

        const { upload } = setup();
        const uploader = upload.gallery.uploader();
        const broke = new Error("the listener broke");
        let after = "none";

        uploader.subscribe(({ status }) => {
          if (status === "complete") {
            throw broke;
          }
        });

        uploader.subscribe(({ status }) => {
          after = status;
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        yield* quiet;

        expect(result.completed.map((file) => file.name)).toStrictEqual([
          "a.png",
        ]);
        expect(after).toBe("complete");
        expect(thrown).toStrictEqual([broke]);
      })
  );

  it.effect(
    "cancels the batch and rethrows in a microtask when onBeforeUpload throws, and still resolves upload()",
    () =>
      Effect.gen(function* throwingBeforeUpload() {
        const thrown: unknown[] = [];
        const scheduled = globalThis.queueMicrotask;

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi
              .spyOn(globalThis, "queueMicrotask")
              .mockImplementation((task) => {
                scheduled(() => {
                  const ran = Result.try(task);

                  if (Result.isFailure(ran)) {
                    thrown.push(ran.failure);
                  }
                });
              })
          ),
          (spy) =>
            Effect.sync(() => {
              spy.mockRestore();
            })
        );

        const broke = new Error("the confirm dialog broke");
        const { upload } = setup();

        const uploader = upload.gallery.uploader({
          onBeforeUpload: () => {
            throw broke;
          },
        });

        uploader.add([pngFile("a.png")]);
        yield* until(uploader, ({ files }) => files.length === 1);

        const result = yield* run(uploader.upload);

        yield* quiet;

        expect([result.completed, result.failed, result.error]).toStrictEqual([
          [],
          [],
          null,
        ]);
        expect(
          uploader.getSnapshot().files.map(({ status }) => status)
        ).toStrictEqual(["idle"]);
        expect(thrown).toStrictEqual([broke]);
      })
  );

  it.effect(
    "keeps a file's progress from going backwards while an automatic retry resends it",
    () =>
      Effect.gen(function* monotoneRetry() {
        const puts: {
          readonly put: Upload;
          readonly done: Deferred.Deferred<Reply, UploadFailure>;
        }[] = [];

        const uploader = yield* openUploader(
          storeOptions("gallery", {
            send: grantOne,
            upload: (put) =>
              Effect.gen(function* holdPut() {
                const done = yield* Deferred.make<Reply, UploadFailure>();

                puts.push({ done, put });

                return yield* Deferred.await(done);
              }),
          })
        );

        const loaded: number[] = [];

        uploader.subscribe(({ files: [file] }) => {
          if (
            file?.status === "uploading" &&
            loaded.at(-1) !== file.progress.loaded
          ) {
            loaded.push(file.progress.loaded);
          }
        });

        const attempt = (index: number) =>
          poll(() => puts.length > index).pipe(
            Effect.flatMap(() => Effect.fromNullishOr(puts[index])),
            Effect.orDie
          );

        uploader.add([pngFile("big.png", new Uint8Array(2000))]);

        const done = yield* Effect.forkChild(run(uploader.upload));
        const dropped = yield* attempt(0);

        dropped.put.onLoaded(1500);
        yield* Deferred.fail(dropped.done, networkFailure);
        yield* TestClock.adjust("1 second");

        const resent = yield* attempt(1);

        resent.put.onLoaded(500);
        yield* TestClock.adjust("100 millis");
        resent.put.onLoaded(2000);
        yield* TestClock.adjust("100 millis");
        yield* Deferred.succeed(resent.done, {
          headers: new Headers(),
          status: 200,
          text: JSON.stringify({
            id: "server-1",
            key: "gallery/big.png",
            ref: "ref.big",
            result: null,
            url: null,
          }),
        });

        const result = yield* Fiber.join(done);

        expect(loaded).toStrictEqual([0, 1500, 2000]);
        expect(result.completed.map((file) => file.name)).toStrictEqual([
          "big.png",
        ]);
      })
  );
});
