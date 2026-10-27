import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

interface WorkerLike {
  readonly addEventListener: (
    type: "message" | "error",
    listener: (event: { readonly data?: unknown }) => void
  ) => void;
  readonly postMessage: (message: {
    readonly file: File;
    readonly size: number;
  }) => void;
  readonly terminate: () => void;
}

type WorkerConstructor = new (url: string) => WorkerLike;

export class ThumbnailFailure extends Data.TaggedError("ThumbnailFailure") {}

const workerSource = `
self.addEventListener("message", async ({ data: { file, size } }) => {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    self.postMessage({ blob: await canvas.convertToBlob({ quality: 0.8, type: "image/webp" }) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
});
`;

const reply = Schema.decodeUnknownOption(
  Schema.Struct({ blob: Schema.instanceOf(Blob) })
);

const workerConstructor = (): Option.Option<WorkerConstructor> => {
  const host: unknown = globalThis;

  return Predicate.hasProperty(host, "Worker") &&
    Predicate.isFunction(host.Worker)
    ? Option.some(
        // SAFETY: a global Worker constructor implements the WorkerLike subset this module calls.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the client compiles without the DOM lib, so the browser constructor is typed by the subset puppy uses
        host.Worker as WorkerConstructor
      )
    : Option.none();
};

const script = Effect.acquireRelease(
  Effect.sync(() =>
    URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }))
  ),
  (url) =>
    Effect.sync(() => {
      URL.revokeObjectURL(url);
    })
);

const spawn = (url: string) =>
  Option.match(workerConstructor(), {
    onNone: () => Effect.fail(new ThumbnailFailure()),
    onSome: (Worker) =>
      Effect.try({
        catch: () => new ThumbnailFailure(),
        try: () => new Worker(url),
      }),
  });

export const thumbnail = (file: File, size: number) =>
  script.pipe(
    Effect.flatMap((url) =>
      Effect.acquireUseRelease(
        spawn(url),
        (worker) =>
          Effect.callback<Blob, ThumbnailFailure>((resume) => {
            worker.addEventListener("message", ({ data }) => {
              resume(
                Option.match(reply(data), {
                  onNone: () => Effect.fail(new ThumbnailFailure()),
                  onSome: ({ blob }) => Effect.succeed(blob),
                })
              );
            });
            worker.addEventListener("error", () => {
              resume(Effect.fail(new ThumbnailFailure()));
            });
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage takes no target origin; only window.postMessage does
            worker.postMessage({ file, size });
          }),
        (worker) =>
          Effect.sync(() => {
            worker.terminate();
          })
      )
    ),
    Effect.scoped
  );
