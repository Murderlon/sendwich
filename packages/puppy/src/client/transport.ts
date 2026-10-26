import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { tokenHeader } from "#protocol";

import type { UploadFailure } from "./failure.js";
import { networkFailure } from "./failure.js";
import type { ClientOptions } from "./types.js";

export interface Reply {
  readonly status: number;
  readonly etag: string | null;
  readonly text: string;
}

export interface Put {
  readonly url: URL;
  readonly token: string;
  readonly file: File;
  readonly onLoaded: (loaded: number) => void;
}

export interface TransportPort {
  readonly send: (request: Request) => Effect.Effect<Reply, UploadFailure>;
  readonly put: (put: Put) => Effect.Effect<Reply, UploadFailure>;
}

export class Transport extends Context.Service<Transport, TransportPort>()(
  "puppy/client/Transport"
) {}

type Fetch = NonNullable<ClientOptions["fetch"]>;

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
      Effect.flatMap((response) =>
        Effect.tryPromise({
          catch: () => networkFailure,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to tryPromise
          try: () => response.text(),
        }).pipe(
          Effect.map((text): Reply => ({
            etag: response.headers.get("etag"),
            status: response.status,
            text,
          }))
        )
      )
    );

const countedBody = ({ file, onLoaded }: Put) => {
  let loaded = 0;

  return Stream.fromReadableStream({
    evaluate: (): ReadableStream<Uint8Array> => file.stream(),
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

const fetchPut = (fetcher: Fetch) => (put: Put) =>
  send(fetcher)(
    new Request(put.url, {
      body: countedBody(put),
      duplex: "half",
      headers: { [tokenHeader]: put.token },
      method: "PUT",
    })
  );

const xhrPut =
  (Xhr: XhrConstructor) =>
  ({ file, onLoaded, token, url }: Put): Effect.Effect<Reply, UploadFailure> =>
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

      xhr.open("PUT", url.href);
      xhr.setRequestHeader(tokenHeader, token);
      xhr.send(file);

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

export const transportFor = (injected: Fetch | undefined): TransportPort => {
  const fetcher = injected ?? platformFetch;

  return {
    put: Option.match(injected === undefined ? browserXhr() : Option.none(), {
      onNone: () => fetchPut(fetcher),
      onSome: xhrPut,
    }),
    send: send(fetcher),
  };
};
