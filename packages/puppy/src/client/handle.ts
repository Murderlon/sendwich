import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { acceptList, sizeBytes } from "#protocol";
import type { Size } from "#protocol/types";

import { abandon, addedOf } from "./lifecycle.js";
import { atLeastOne } from "./shared.js";
import type { StoreOptions } from "./store.js";
import { openStore, openUploader } from "./store.js";
import type { Strategy } from "./strategy.js";
import type {
  CompletedFile,
  DroppedFile,
  Messages,
  PreviewOption,
  Progress,
  SavedFile,
  Transform,
  UploadFile,
  UploadHandle,
} from "./types.js";

interface BatchSettings<Meta, Input> {
  readonly input?: Input;
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

interface UploaderSettings<Done, Meta, Input> {
  readonly input?: Input | (() => Input);
  readonly autoUpload?: boolean;
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly transform?: Transform | readonly Transform[];
  readonly preview?: PreviewOption;
  readonly source?: {
    readonly accept?: readonly string[];
    readonly maxSize?: Size;
  };
  readonly meta?: (file: File) => Meta;
  readonly onBeforeAdd?: (file: File) => File | false;
  readonly onBeforeUpload?: (batch: {
    readonly files: readonly UploadFile<Done, Meta>[];
    readonly input: Input;
    readonly signal: AbortSignal;
  }) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (file: CompletedFile<Done, Meta>) => void;
  readonly files?: readonly SavedFile<Done, Meta>[];
}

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

const decodeLimits = Schema.decodeUnknownResult(
  Schema.Struct({
    concurrency: Schema.optional(atLeastOne),
    preview: Schema.optional(
      Schema.Union([Schema.Boolean, Schema.Struct({ size: atLeastOne })])
    ),
    retry: Schema.optional(
      Schema.Struct({ attempts: Schema.optional(atLeastOne) })
    ),
    source: Schema.optional(
      Schema.Struct({
        accept: Schema.optionalKey(acceptList),
        maxSize: Schema.optionalKey(sizeBytes),
      })
    ),
  })
);

const limits = (
  call: "upload" | "uploader",
  defaultAttempts: number,
  given: Pick<
    UploaderSettings<unknown, unknown, unknown>,
    "concurrency" | "preview" | "retry" | "source"
  >
) => {
  const { concurrency, preview, retry, source } = decodeLimits(given).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(`puppy ${call} options are not valid: ${issue.message}`)
    )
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
  let reported = 0;

  return ({ progress }: { readonly progress: Progress }) => {
    if (progress.loaded !== reported) {
      reported = progress.loaded;
      onProgress(progress);
    }
  };
};

const aborted = (signal: AbortSignal) =>
  Effect.callback<AbortSignal>((resume) => {
    const abort = () => {
      resume(Effect.succeed(signal));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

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
