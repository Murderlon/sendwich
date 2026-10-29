import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import type { Json } from "#protocol";

import type { Meta, View } from "./lifecycle.js";
import { addedOf, defaultMessages } from "./lifecycle.js";
import type { CachedConfig } from "./requests.js";
import { puppyStrategy, withSignal } from "./requests.js";
import type { Outcome, StoreOptions } from "./store.js";
import { openStore, openUploader } from "./store.js";
import { transportFor } from "./transport.js";
import type {
  Client,
  ClientOptions,
  CompletedFile,
  DroppedFile,
  PreviewOption,
  Progress,
  RouterTypes,
  Transform,
} from "./types.js";

export type { ErrorHint, RouteConfig } from "#protocol";

export type {
  BoundUploader,
  CanceledFile,
  Client,
  ClientOptions,
  CompletedFile,
  DroppedFile,
  FailedFile,
  FileBase,
  Messages,
  PreviewOption,
  Progress,
  Rejection,
  RouteClient,
  RouterTypes,
  Transform,
  UploadError,
  UploadFile,
  UploadHandle,
  UploadOptions,
  UploadProof,
  UploadResult,
  Uploader,
  UploaderOptions,
  UploaderSnapshot,
  UploadingFile,
  WaitingFile,
} from "./types.js";

interface LooseOptions {
  readonly input?: Json;
  readonly meta?: (file: File) => Meta;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

interface LooseUploaderOptions {
  readonly config?: unknown;
  readonly input?: Json | (() => Json | undefined);
  readonly autoUpload?: boolean;
  readonly concurrency?: number;
  readonly retry?: { readonly attempts?: number };
  readonly transform?: Transform | readonly Transform[];
  readonly preview?: PreviewOption;
  readonly sourceAccept?: readonly string[];
  readonly onBeforeAdd?: (file: File) => File | false;
  readonly onBeforeUpload?: (batch: {
    readonly files: readonly View<Json, "verified">[];
    readonly input: Json | undefined;
    readonly signal: AbortSignal;
  }) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (file: CompletedFile<unknown, Meta>) => void;
}

const reserved = (name: string) => name === "then" || name.startsWith("$");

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

const noMeta = () => ({});

const progressReporter = (onProgress: (progress: Progress) => void) => {
  let reported = 0;

  return ({ progress }: { readonly progress: Progress }) => {
    if (progress.loaded !== reported) {
      reported = progress.loaded;
      onProgress(progress);
    }
  };
};

export const createClient = <R extends RouterTypes>(
  options: ClientOptions = {}
): Client<R> => {
  const cache = Ref.makeUnsafe(Option.none<CachedConfig>());
  const ids = Ref.makeUnsafe(0);
  const messages = { ...defaultMessages, ...options.messages };
  const transport = transportFor();
  const url = options.url ?? "/api/upload";

  const routeClient = (route: string) => ({
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands Effect.runPromise's Promise to the caller
    upload: (
      files: Iterable<File | DroppedFile>,
      batch: LooseOptions = {}
    ): Promise<Outcome<Json, "verified">> =>
      Effect.runPromise(
        withSignal(
          Effect.scoped(
            Effect.gen(function* uploadOnce() {
              const store = yield* openStore({
                attempts: 1,
                autoUpload: false,
                concurrency: 3,
                ids,
                input: batch.input,
                messages,
                metaOf: batch.meta ?? noMeta,
                strategy: puppyStrategy({
                  attempts: 1,
                  cache,
                  config: undefined,
                  headers: options.headers,
                  route,
                  transport,
                  url,
                }),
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
    uploader: (uploader: LooseUploaderOptions = {}) => {
      const { attempts, concurrency, preview } = limits({
        attempts: uploader.retry?.attempts ?? 3,
        concurrency: uploader.concurrency ?? 3,
        preview: uploader.preview ?? false,
      });

      const store: StoreOptions<Json, "verified"> = {
        attempts,
        autoUpload: uploader.autoUpload ?? false,
        concurrency,
        ids,
        input: uploader.input,
        messages,
        metaOf: noMeta,
        onBeforeAdd: uploader.onBeforeAdd,
        onBeforeUpload: uploader.onBeforeUpload,
        onFileComplete: uploader.onFileComplete,
        preview,
        sourceAccept: uploader.sourceAccept,
        strategy: puppyStrategy({
          attempts,
          cache,
          config: uploader.config,
          headers: options.headers,
          route,
          transport,
          url,
        }),
        transforms:
          uploader.transform === undefined ? [] : [uploader.transform].flat(),
      };

      return Effect.runSync(openUploader(store));
    },
  });

  // SAFETY: the proxy answers every route name in R with routeClient, and Client<R> is the typed view of routeClient's loose options and results.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- route names exist only in R, so no runtime value can carry the mapped type
  return new Proxy(
    {},
    {
      get: (_target, name) =>
        Predicate.isString(name) && !reserved(name)
          ? routeClient(name)
          : undefined,
    }
  ) as Client<R>;
};
