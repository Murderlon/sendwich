import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";

import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import type { CachedConfig } from "./requests.js";
import { puppyStrategy } from "./requests.js";
import { transportFor } from "./transport.js";
import type { Client, ClientOptions, RouterTypes } from "./types.js";

export { httpUpload } from "./http-upload.js";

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
  HttpUploadContext,
  HttpUploadOptions,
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

const reserved = (name: string) => name === "then" || name.startsWith("$");

export const createClient = <R extends RouterTypes>(
  options: ClientOptions = {}
): Client<R> => {
  const cache = Ref.makeUnsafe(Option.none<CachedConfig>());
  const ids = Ref.makeUnsafe(0);
  const messages = { ...defaultMessages, ...options.messages };
  const transport = transportFor();
  const url = options.url ?? "/api/upload";

  const routeClient = (route: string) =>
    looseHandle({
      attempts: 3,
      ids,
      messages,
      strategy: ({ attempts, config }) =>
        puppyStrategy({
          attempts,
          cache,
          config,
          headers: options.headers,
          route,
          transport,
          url,
        }),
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
