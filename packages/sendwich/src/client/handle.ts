import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import type { Issue } from "#protocol/types";

import {
  accept,
  count,
  invalidOption,
  optional,
  size,
  validOptions,
} from "./checks.js";
import { abandon, addedOf } from "./lifecycle.js";
import { aborted } from "./shared.js";
import type { StoreOptions } from "./store.js";
import { openStore, openUploader } from "./store.js";
import type { Strategy } from "./strategy.js";
import type {
  BatchOptions,
  DroppedFile,
  Messages,
  PreviewOption,
  Progress,
  UploaderFields,
  UploadHandle,
} from "./types.js";

type BatchSettings<Meta, Input> = BatchOptions<Meta> & {
  readonly input?: Input;
};

type UploaderSettings<Done, Meta, Input> = UploaderFields<Done, Meta, Input> & {
  readonly input?: Input | (() => Input);
};

export interface HandleSpec<Done, Meta, Input> {
  readonly messages: Messages;
  readonly attempts: number;
  readonly strategy: Strategy<Done, Meta, Input>;
}

const readerOf = <Input>(
  given: Input | (() => Input) | undefined
): (() => Input) => {
  if (Predicate.isFunction(given)) {
    return given;
  }

  // SAFETY: UploadHandle's options tuples require input whenever Input excludes undefined, so an absent input is a value of Input.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the link between an optional input and an Input that includes undefined lives in a conditional type no runtime check can name
  return () => given as Input;
};

type Source = NonNullable<UploaderFields<never, never, never>["source"]>;

const retryCheck = (retry: { readonly attempts?: number }) =>
  Predicate.isObject(retry)
    ? Result.map(
        optional(
          retry.attempts,
          count(
            ["retry", "attempts"],
            "Pass how many times to try each file, such as 3."
          )
        ),
        (attempts) => ({ attempts })
      )
    : invalidOption(
        ["retry"],
        "is not an object",
        "Pass { attempts }, such as { attempts: 3 }."
      );

const previewCheck = (
  preview: PreviewOption
): Result.Result<PreviewOption, Issue> => {
  if (Predicate.isBoolean(preview)) {
    return Result.succeed(preview);
  }

  return Predicate.isObject(preview)
    ? Result.map(
        count(
          ["preview", "size"],
          "Pass the longest side of each preview in pixels, such as 200."
        )(preview.size),
        (side) => ({ size: side })
      )
    : invalidOption(
        ["preview"],
        "is not a boolean or an object",
        "Pass true to show a preview of each image, or { size } with its longest side in pixels, such as { size: 200 }."
      );
};

const sourceCheck = (source: Source) =>
  Predicate.isObject(source)
    ? Result.all({
        accept: optional(source.accept, accept(["source", "accept"])),
        maxSize: optional(source.maxSize, size(["source", "maxSize"])),
      })
    : invalidOption(
        ["source"],
        "is not an object",
        'Pass { accept, maxSize } to limit the files a user picks before transform runs, such as { maxSize: "40MB" }.'
      );

const limits = (
  call: "upload" | "uploader",
  defaultAttempts: number,
  given: Pick<
    UploaderSettings<unknown, unknown, unknown>,
    "concurrency" | "preview" | "retry" | "source"
  >
) => {
  const { concurrency, preview, retry, source } = validOptions(
    call,
    Result.all({
      concurrency: optional(
        given.concurrency,
        count(["concurrency"], "Pass how many files upload at once, such as 3.")
      ),
      preview: optional(given.preview, previewCheck),
      retry: optional(given.retry, retryCheck),
      source: optional(given.source, sourceCheck),
    })
  );

  return {
    attempts: retry?.attempts ?? defaultAttempts,
    concurrency: concurrency ?? 3,
    preview: preview ?? false,
    source,
  };
};

const noMeta = <Meta>(): Partial<Meta> => ({});

const progressReporter = (onProgress: (progress: Progress) => void) => {
  let reported = { bytesPerSecond: 0, loaded: 0 };

  return ({ progress }: { readonly progress: Progress }) => {
    if (
      progress.loaded !== reported.loaded ||
      progress.bytesPerSecond !== reported.bytesPerSecond
    ) {
      reported = progress;
      onProgress(progress);
    }
  };
};

export const looseHandle = <Done, Meta, Input>({
  attempts: defaultAttempts,
  messages,
  strategy,
}: HandleSpec<Done, Meta, Input>): UploadHandle<Done, Meta, Input> => ({
  upload: (
    files: Iterable<File | DroppedFile>,
    batch: BatchSettings<Meta, Input> = {}
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* uploadOnce() {
          const { attempts, concurrency } = limits(
            "upload",
            defaultAttempts,
            batch
          );

          const store = yield* openStore({
            attempts,
            autoUpload: false,
            concurrency,
            input: readerOf(batch.input),
            messages,
            metaOf: batch.meta ?? noMeta,
            strategy,
            transforms: [],
          });

          if (batch.onProgress !== undefined) {
            store.listeners.add(progressReporter(batch.onProgress));
          }

          yield* store.add(Array.from(files, addedOf<Done, Meta>));

          if (batch.signal !== undefined) {
            yield* Effect.forkScoped(
              aborted(batch.signal).pipe(
                Effect.andThen(store.command(abandon))
              ),
              { startImmediately: true }
            );
          }

          const { canceled, completed, failed, rejections } =
            yield* store.upload;

          const sources = store.sources();

          const withInput = <Entry extends { readonly id: string }>(
            entries: readonly Entry[]
          ) =>
            entries.flatMap((entry) => {
              const file = sources.get(entry.id);

              return file === undefined ? [] : [{ ...entry, file }];
            });

          return {
            canceled: withInput(canceled),
            completed: withInput(completed),
            failed: withInput(failed),
            rejections,
          };
        })
      ).pipe(Effect.orDie)
    ),
  uploader: (
    given:
      | UploaderSettings<Done, Meta, Input>
      | (() => UploaderSettings<Done, Meta, Input>) = {}
  ) => {
    const read = Predicate.isFunction(given) ? given : () => given;
    const once = read();

    const { attempts, concurrency, preview, source } = limits(
      "uploader",
      defaultAttempts,
      once
    );

    const store: StoreOptions<Done, Meta, Input> = {
      attempts,
      autoUpload: once.autoUpload ?? false,
      concurrency,
      files: once.files,
      input: () => readerOf(read().input)(),
      messages,
      metaOf: (file) => (read().meta ?? noMeta)(file),
      get onBeforeAdd() {
        return read().onBeforeAdd;
      },
      get onBeforeUpload() {
        return read().onBeforeUpload;
      },
      get onFileComplete() {
        return read().onFileComplete;
      },
      preview,
      source,
      strategy,
      transforms: once.transform === undefined ? [] : [once.transform].flat(),
    };

    return Effect.runSync(openUploader(store));
  },
});
