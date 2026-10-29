import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { addedOf } from "./lifecycle.js";
import type { StoreOptions } from "./store.js";
import { openStore, openUploader } from "./store.js";
import type { Strategy } from "./strategy.js";
import type {
  CompletedFile,
  DroppedFile,
  Messages,
  PreviewOption,
  Progress,
  Transform,
  UploadFile,
  UploadHandle,
  UploadProof,
} from "./types.js";

interface BatchSettings<Meta, Input> {
  readonly input?: Input;
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

interface UploaderSettings<Done, Meta, Input, Proof extends UploadProof> {
  readonly config?: unknown;
  readonly input?: Input | (() => Input);
  readonly autoUpload?: boolean;
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly transform?: Transform | readonly Transform[];
  readonly preview?: PreviewOption;
  readonly sourceAccept?: readonly string[];
  readonly onBeforeAdd?: (file: File) => File | false;
  readonly onBeforeUpload?: (batch: {
    readonly files: readonly UploadFile<Done, Meta, Proof>[];
    readonly input: Input;
    readonly signal: AbortSignal;
  }) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (file: CompletedFile<Done, Meta, Proof>) => void;
}

export interface StrategySettings {
  readonly attempts: number;
  readonly config: unknown;
}

export interface HandleSpec<Done, Meta, Input, Proof extends UploadProof> {
  readonly ids: Ref.Ref<number>;
  readonly messages: Messages;
  readonly attempts: number;
  readonly strategy: (
    settings: StrategySettings
  ) => Strategy<Done, Meta, Input, Proof>;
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

const atLeastOne = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const limits = Schema.decodeUnknownSync(
  Schema.Struct({
    attempts: atLeastOne,
    concurrency: atLeastOne,
    preview: Schema.Union([
      Schema.Boolean,
      Schema.Struct({ size: atLeastOne }),
    ]),
  })
);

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

const abortedBy = (signal: AbortSignal) =>
  Effect.callback<never>((resume) => {
    const abort = () => {
      resume(Effect.die(signal.reason));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

const withSignal = <A, E, R>(
  program: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined
): Effect.Effect<A, E, R> =>
  signal === undefined ? program : Effect.raceFirst(abortedBy(signal), program);

export const looseHandle = <Done, Meta, Input, Proof extends UploadProof>({
  attempts: defaultAttempts,
  ids,
  messages,
  strategy,
}: HandleSpec<Done, Meta, Input, Proof>): Pick<
  UploadHandle<Done, Meta, Input, Proof>,
  "upload" | "uploader"
> => ({
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands Effect.runPromise's Promise to the caller
  upload: (
    files: Iterable<File | DroppedFile>,
    batch: BatchSettings<Meta, Input> = {}
  ) =>
    Effect.runPromise(
      withSignal(
        Effect.scoped(
          Effect.gen(function* uploadOnce() {
            const store = yield* openStore({
              attempts: 1,
              autoUpload: false,
              concurrency: 3,
              ids,
              input: readerOf(batch.input),
              messages,
              metaOf: batch.meta ?? noMeta,
              strategy: strategy({ attempts: 1, config: undefined }),
              transforms: [],
            });

            if (batch.onProgress !== undefined) {
              store.listeners.add(progressReporter(batch.onProgress));
            }

            yield* store.add(Array.from(files, addedOf));

            return yield* store.upload;
          })
        ).pipe(Effect.orDie),
        batch.signal
      )
    ),
  uploader: (uploader: UploaderSettings<Done, Meta, Input, Proof> = {}) => {
    const { attempts, concurrency, preview } = limits({
      attempts: uploader.retry?.attempts ?? defaultAttempts,
      concurrency: uploader.concurrency ?? 3,
      preview: uploader.preview ?? false,
    });

    const store: StoreOptions<Done, Meta, Input, Proof> = {
      attempts,
      autoUpload: uploader.autoUpload ?? false,
      concurrency,
      ids,
      input: readerOf(uploader.input),
      messages,
      metaOf: noMeta,
      onBeforeAdd: uploader.onBeforeAdd,
      onBeforeUpload: uploader.onBeforeUpload,
      onFileComplete: uploader.onFileComplete,
      preview,
      sourceAccept: uploader.sourceAccept,
      strategy: strategy({ attempts, config: uploader.config }),
      transforms:
        uploader.transform === undefined ? [] : [uploader.transform].flat(),
    };

    return Effect.runSync(openUploader(store));
  },
});
