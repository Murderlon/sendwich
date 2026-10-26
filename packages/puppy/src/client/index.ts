import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";

import type { Json } from "#protocol";

import { Transport, transportFor } from "./transport.js";
import type {
  Client,
  ClientOptions,
  Progress,
  RouterTypes,
  UploadFiles,
} from "./types.js";
import type { CachedConfig, Outcome } from "./upload.js";
import { uploadBatch, withSignal } from "./upload.js";

export type {
  Client,
  ClientOptions,
  CompletedFile,
  FailedFile,
  FileBase,
  Progress,
  Rejection,
  RouteClient,
  RouterTypes,
  UploadError,
  UploadFiles,
  UploadOptions,
  UploadResult,
} from "./types.js";

interface LooseOptions {
  readonly input?: unknown;
  readonly meta?: (file: File) => Json;
  readonly onProgress?: (progress: Progress) => void;
  readonly signal?: AbortSignal;
}

const reserved = (name: string) => name === "then" || name.startsWith("$");

export const createClient = <R extends RouterTypes>(
  options: ClientOptions = {}
): Client<R> => {
  const cache = Ref.makeUnsafe(Option.none<CachedConfig>());
  const ids = Ref.makeUnsafe(0);

  const routeClient = (route: string) => ({
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands Effect.runPromise's Promise to the caller
    upload: (files: UploadFiles, batch: LooseOptions = {}): Promise<Outcome> =>
      Effect.runPromise(
        withSignal(
          uploadBatch({
            cache,
            files: [...files],
            ids,
            input: batch.input,
            meta: batch.meta,
            onProgress: batch.onProgress,
            route,
            url: options.url ?? "/api/upload",
          }).pipe(
            Effect.provideService(Transport, transportFor(options.fetch))
          ),
          batch.signal
        )
      ),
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
