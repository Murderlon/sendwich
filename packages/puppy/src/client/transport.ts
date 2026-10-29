import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { networkFailure, UploadFailure } from "./failure.js";

export interface Reply {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

export type UploadMethod = "PATCH" | "POST" | "PUT";

export type Credentials = "include" | "omit" | "same-origin";

export interface Upload {
  readonly url: URL;
  readonly method: UploadMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: File | FormData;
  readonly credentials: Credentials;
  readonly stream: boolean;
  readonly stall: Option.Option<number>;
  readonly onLoaded: (loaded: number) => void;
}

export interface TransportPort {
  readonly send: (request: Request) => Effect.Effect<Reply, UploadFailure>;
  readonly upload: (upload: Upload) => Effect.Effect<Reply, UploadFailure>;
}

type Fetch = (request: Request) => Promise<Response>;

interface XhrLike {
  readonly status: number;
  readonly responseText: string;
  withCredentials: boolean;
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
  readonly getAllResponseHeaders: () => string;
  readonly send: (body: Blob | FormData) => void;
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
          Effect.map((text): Reply => ({ headers, status, text }))
        )
      )
    );

const countedBody = (body: File, onLoaded: (loaded: number) => void) => {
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

const fetchUpload =
  (fetcher: Fetch) =>
  ({ body, credentials, headers, method, onLoaded, stream, url }: Upload) =>
    Effect.suspend(() => {
      const init: StreamingInit = {
        body:
          stream && body instanceof File ? countedBody(body, onLoaded) : body,
        credentials,
        duplex: "half",
        headers,
        method,
      };

      return send(fetcher)(new Request(url, init));
    });

const headersOf = (raw: string) =>
  new Headers(
    raw.split("\r\n").flatMap((line) => {
      const colon = line.indexOf(":");

      return colon > 0
        ? [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]]
        : [];
    })
  );

const xhrUpload =
  (Xhr: XhrConstructor) =>
  ({
    body,
    credentials,
    headers,
    method,
    onLoaded,
    url,
  }: Upload): Effect.Effect<Reply, UploadFailure> =>
    Effect.callback((resume) => {
      const xhr = new Xhr();

      xhr.withCredentials = credentials === "include";

      xhr.upload.addEventListener("progress", (event) => {
        onLoaded(event.loaded);
      });

      xhr.addEventListener("load", () => {
        resume(
          Effect.succeed({
            headers: headersOf(xhr.getAllResponseHeaders()),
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

const stalled = (millis: number) =>
  new UploadFailure({
    error: {
      code: "timeout",
      message: `The upload stalled: nothing moved for ${millis} ms. Check the connection and try again.`,
      retryable: true,
    },
  });

const watched =
  (upload: (upload: Upload) => Effect.Effect<Reply, UploadFailure>) =>
  (request: Upload): Effect.Effect<Reply, UploadFailure> =>
    Option.match(request.stall, {
      onNone: () => upload(request),
      onSome: (millis) =>
        Effect.gen(function* watchStall() {
          const moved = yield* Queue.sliding<number>(1);

          const watchdog = Queue.take(moved).pipe(
            Effect.timeoutOrElse({
              duration: millis,
              orElse: () => Effect.fail(stalled(millis)),
            }),
            Effect.forever
          );

          return yield* upload({
            ...request,
            onLoaded: (loaded) => {
              request.onLoaded(loaded);
              Queue.offerUnsafe(moved, loaded);
            },
          }).pipe(Effect.raceFirst(watchdog));
        }),
    });

const pageLocation = (part: "href" | "origin") => {
  const host: unknown = globalThis;

  return Predicate.hasProperty(host, "location") &&
    Predicate.hasProperty(host.location, part) &&
    Predicate.isString(host.location[part])
    ? host.location[part]
    : undefined;
};

export const resolveUrl = <E>(url: string, unresolved: () => E) =>
  Effect.try({
    catch: unresolved,
    try: () => new URL(url, pageLocation("href")),
  });

export const placeOf = (url: URL) => `${url.origin}${url.pathname}`;

export const transportFor = (
  fetcher: Fetch = platformFetch
): TransportPort => ({
  send: send(fetcher),
  upload: watched(
    Option.match(browserXhr(), {
      onNone: () => fetchUpload(fetcher),
      onSome:
        (Xhr) =>
        (request: Upload): Effect.Effect<Reply, UploadFailure> =>
          request.credentials === "omit" &&
          pageLocation("origin") === request.url.origin
            ? fetchUpload(fetcher)(request)
            : xhrUpload(Xhr)(request),
    })
  ),
});
