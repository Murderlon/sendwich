import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import type { UploadFailure } from "./failure.js";
import { networkFailure } from "./failure.js";

export interface Reply {
  readonly status: number;
  readonly etag: string | null;
  readonly text: string;
}

export type UploadMethod = "PATCH" | "POST" | "PUT";

export interface Upload {
  readonly url: URL;
  readonly method: UploadMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: File;
  readonly onLoaded: (loaded: number) => void;
}

export interface TransportPort {
  readonly send: (request: Request) => Effect.Effect<Reply, UploadFailure>;
  readonly upload: (upload: Upload) => Effect.Effect<Reply, UploadFailure>;
}

export class Transport extends Context.Service<Transport, TransportPort>()(
  "puppy/client/Transport"
) {}

type Fetch = (request: Request) => Promise<Response>;

interface XhrLike {
  readonly status: number;
  readonly responseText: string;
  readonly upload: {
    readonly addEventListener: (
      type: "progress",
      listener: (event: { readonly loaded: number }) => void
    ) => void;
  };
  readonly addEventListener: (
    type: "load" | "error",
    listener: () => void
  ) => void;
  readonly open: (method: string, url: string) => void;
  readonly setRequestHeader: (name: string, value: string) => void;
  readonly send: (body: Blob) => void;
  readonly abort: () => void;
}

type XhrConstructor = new () => XhrLike;

const send =
  (fetcher: Fetch) =>
  (request: Request): Effect.Effect<Reply, UploadFailure> =>
    Effect.tryPromise({
      catch: () => networkFailure,
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands fetch's Promise to tryPromise
      try: (signal) => fetcher(new Request(request, { signal })),
    }).pipe(
      Effect.flatMap(({ body, headers, status }) =>
        (body === null
          ? Stream.empty
          : Stream.fromReadableStream({
              evaluate: () => body,
              onError: () => networkFailure,
            })
        ).pipe(
          Stream.decodeText,
          Stream.mkString,
          Effect.map((text): Reply => ({
            etag: headers.get("etag"),
            status,
            text,
          }))
        )
      )
    );

const countedBody = ({ body, onLoaded }: Upload) => {
  let loaded = 0;

  return Stream.fromReadableStream({
    evaluate: (): ReadableStream<Uint8Array> => body.stream(),
    onError: () => networkFailure,
  }).pipe(
    Stream.tap((chunk) =>
      Effect.sync(() => {
        loaded += chunk.byteLength;
        onLoaded(loaded);
      })
    ),
    Stream.toReadableStream()
  );
};

type StreamingInit = RequestInit & { readonly duplex: "half" };

const fetchUpload = (fetcher: Fetch) => (upload: Upload) =>
  Effect.suspend(() => {
    const init: StreamingInit = {
      body: countedBody(upload),
      duplex: "half",
      headers: upload.headers,
      method: upload.method,
    };

    return send(fetcher)(new Request(upload.url, init));
  });

const xhrUpload =
  (Xhr: XhrConstructor) =>
  ({
    body,
    headers,
    method,
    onLoaded,
    url,
  }: Upload): Effect.Effect<Reply, UploadFailure> =>
    Effect.callback((resume) => {
      const xhr = new Xhr();

      xhr.upload.addEventListener("progress", (event) => {
        onLoaded(event.loaded);
      });

      xhr.addEventListener("load", () => {
        resume(
          Effect.succeed({
            etag: null,
            status: xhr.status,
            text: xhr.responseText,
          })
        );
      });

      xhr.addEventListener("error", () => {
        resume(Effect.fail(networkFailure));
      });

      xhr.open(method, url.href);

      for (const [name, value] of Object.entries(headers)) {
        xhr.setRequestHeader(name, value);
      }

      xhr.send(body);

      return Effect.sync(() => {
        xhr.abort();
      });
    });

const browserXhr = (): Option.Option<XhrConstructor> => {
  const host: unknown = globalThis;

  return Predicate.hasProperty(host, "XMLHttpRequest") &&
    Predicate.isFunction(host.XMLHttpRequest)
    ? Option.some(
        // SAFETY: a global XMLHttpRequest constructor implements the XhrLike subset this module calls.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repo has no DOM lib, so the browser constructor is typed by the subset puppy uses
        host.XMLHttpRequest as XhrConstructor
      )
    : Option.none();
};

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the platform fetch already returns a Promise
const platformFetch: Fetch = (request) =>
  // @effect-diagnostics-next-line globalFetch:off -- the default transport is the platform fetch, read when an upload starts so SSR imports touch no global
  fetch(request);

export const transportFor = (
  fetcher: Fetch = platformFetch
): TransportPort => ({
  send: send(fetcher),
  upload: Option.match(browserXhr(), {
    onNone: () => fetchUpload(fetcher),
    onSome: xhrUpload,
  }),
});
