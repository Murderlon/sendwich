import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { tokenHeader } from "#protocol";

import type { HookError, HookStage, StorageOperation } from "./failures.js";
import {
  CryptoFailure,
  fromHook,
  InvalidStorageResult,
  StorageFailure,
} from "./failures.js";
import type {
  ByteRange,
  ObjectBody,
  ObjectHead,
  PresignOptions,
  PresignedUpload,
  PutOutcome,
  Storage,
} from "./storage.js";
import type { MaybePromise } from "./types.js";

export class Hmac extends Context.Service<
  Hmac,
  {
    readonly sign: (
      secret: string,
      message: Uint8Array<ArrayBuffer>
    ) => Effect.Effect<Uint8Array<ArrayBuffer>>;
    readonly verify: (
      secret: string,
      message: Uint8Array<ArrayBuffer>,
      signature: Uint8Array<ArrayBuffer>
    ) => Effect.Effect<boolean>;
  }
>()("puppy/server/Hmac") {}

export type CoreServices = Hmac | Crypto.Crypto;

const encoder = new TextEncoder();

const subtleCall = <A>(
  operation: CryptoFailure["operation"],
  call: () => Promise<A>
): Effect.Effect<A> =>
  Effect.tryPromise({
    catch: (cause) => new CryptoFailure({ cause, operation }),
    try: call,
  }).pipe(Effect.orDie);

export const webCryptoLayer = (
  host: typeof globalThis.crypto
): Layer.Layer<CoreServices> => {
  const importKey = (secret: string, operation: "sign" | "verify") =>
    subtleCall(
      operation,
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
      () =>
        host.subtle.importKey(
          "raw",
          encoder.encode(secret),
          { hash: "SHA-256", name: "HMAC" },
          false,
          [operation]
        )
    );

  const hmac = Layer.succeed(Hmac, {
    sign: (secret, message) =>
      importKey(secret, "sign").pipe(
        Effect.flatMap((key) =>
          subtleCall(
            "sign",
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
            () => host.subtle.sign("HMAC", key, message)
          )
        ),
        Effect.map((signature) => new Uint8Array(signature))
      ),
    verify: (secret, message, signature) =>
      importKey(secret, "verify").pipe(
        Effect.flatMap((key) =>
          subtleCall(
            "verify",
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
            () => host.subtle.verify("HMAC", key, signature, message)
          )
        )
      ),
  });

  const crypto = Layer.succeed(
    Crypto.Crypto,
    Crypto.make({
      digest: (algorithm, data) =>
        subtleCall(
          "digest",
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
          () => host.subtle.digest(algorithm, new Uint8Array(data))
        ).pipe(Effect.map((digest) => new Uint8Array(digest))),
      randomBytes: (size) => host.getRandomValues(new Uint8Array(size)),
    })
  );

  return Layer.mergeAll(hmac, crypto);
};

export const newUploadId: Effect.Effect<string, never, Crypto.Crypto> =
  Crypto.Crypto.pipe(
    Effect.flatMap((crypto) => crypto.randomBytes(16)),
    Effect.map(Base64Url.encode),
    Effect.orDie
  );

export const invokeUser = <Args extends readonly unknown[], A>(
  stage: HookStage,
  hook: (...args: Args) => MaybePromise<A>,
  ...args: Args
): Effect.Effect<A, HookError> =>
  Effect.tryPromise({
    catch: fromHook(stage),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the hook's result to tryPromise
    try: () => Promise.resolve(hook(...args)),
  });

export interface StoragePort {
  readonly id: string;
  readonly put: (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: {
      readonly size: number;
      readonly type: string;
      readonly uploadId: string;
    }
  ) => Effect.Effect<PutOutcome, StorageFailure>;
  readonly get: (
    key: string,
    range?: ByteRange
  ) => Effect.Effect<ObjectBody | null, StorageFailure>;
  readonly head: (
    key: string
  ) => Effect.Effect<ObjectHead | null, StorageFailure>;
  readonly url: (
    key: string,
    expiresIn?: number
  ) => Effect.Effect<string | null, StorageFailure>;
  readonly delete: (key: string) => Effect.Effect<void, StorageFailure>;
  readonly presign: Option.Option<
    (
      key: string,
      options: Omit<PresignOptions, "signal">
    ) => Effect.Effect<PresignedUpload, StorageFailure>
  >;
}

const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const headFields = {
  size: byteCount,
  type: Schema.String,
  uploadId: Schema.NullOr(Schema.String),
};

const objectHead = Schema.NullOr(Schema.Struct(headFields));

const objectBody = Schema.NullOr(
  Schema.Struct({
    ...headFields,
    body: Schema.declare(
      (value): value is ReadableStream<Uint8Array> =>
        value instanceof ReadableStream,
      { expected: "a ReadableStream" }
    ),
  })
);

const decodeHead = Schema.decodeUnknownResult(objectHead);

const decodeBody = Schema.decodeUnknownResult(objectBody);

const decodePut = Schema.decodeUnknownResult(
  Schema.Literals(["written", "exists"])
);

const decodeUrl = Schema.decodeUnknownResult(Schema.NullOr(Schema.String));

const forbiddenHeaderNames = new Set([
  tokenHeader,
  "accept-charset",
  "accept-encoding",
  "access-control-request-headers",
  "access-control-request-method",
  "connection",
  "content-length",
  "cookie",
  "cookie2",
  "date",
  "dnt",
  "expect",
  "host",
  "keep-alive",
  "origin",
  "referer",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "via",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
]);

const forbiddenHeaderPrefixes = ["proxy-", "sec-"];

const browserForbids = (name: string) => {
  const lower = name.toLowerCase();

  return (
    forbiddenHeaderNames.has(lower) ||
    forbiddenHeaderPrefixes.some((prefix) => lower.startsWith(prefix))
  );
};

const headerName = /^[!#$%&'*+.^_`|~\w-]+$/u;

const headerValue = /^[\t\u0020-\u007E\u0080-\u00FF]*$/u;

const presignedHeaders = Schema.Record(Schema.String, Schema.String).check(
  Schema.makeFilter((headers: Readonly<Record<string, string>>) => {
    const forbidden = Object.keys(headers).find(browserForbids);

    if (forbidden !== undefined) {
      return `presign returned the header "${forbidden}", which a browser cannot send to the bucket. Sign it into the URL instead, and return only the headers the client must send with the PUT.`;
    }

    const malformed = Object.entries(headers).find(
      ([name, value]) => !headerName.test(name) || !headerValue.test(value)
    );

    return (
      malformed === undefined ||
      `presign returned the header "${malformed[0]}" with a name or value a request cannot carry. Return token header names and values without control characters.`
    );
  })
);

const presignedUrl = Schema.String.check(
  Schema.makeFilter((url: string) => {
    const parsed = URL.canParse(url) ? new URL(url) : null;

    if (parsed === null || !/^https?:$/u.test(parsed.protocol)) {
      return `presign returned the url "${url}", which is not an absolute http(s) URL. Return the full presigned URL, such as "https://bucket.example.com/key?X-Amz-Signature=...".`;
    }

    return (
      (parsed.username === "" && parsed.password === "") ||
      `presign returned a url for ${parsed.host} with a username or password in it, which fetch refuses to send. Sign the credentials into the query string instead.`
    );
  })
);

const decodePresigned = Schema.decodeUnknownResult(
  Schema.Struct({
    headers: presignedHeaders,
    method: Schema.Literal("PUT"),
    url: presignedUrl,
  })
);

export const storagePort = (storage: Storage): StoragePort => {
  const call = <R, A>(
    operation: StorageOperation,
    key: string,
    run: (signal: AbortSignal) => Promise<R>,
    decode: (value: R) => Result.Result<A, Schema.SchemaError>
  ): Effect.Effect<A, StorageFailure> =>
    Effect.tryPromise({
      catch: (cause) =>
        new StorageFailure({ cause, key, operation, storageId: storage.id }),
      try: run,
    }).pipe(
      Effect.flatMap((value) =>
        Result.match(decode(value), {
          onFailure: (error) =>
            Effect.die(
              new InvalidStorageResult({
                key,
                operation,
                reason: error.message,
                storageId: storage.id,
              })
            ),
          onSuccess: Effect.succeed,
        })
      )
    );

  return {
    delete: (key) =>
      call(
        "delete",
        key,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
        () => storage.delete(key),
        () => Result.void
      ),
    get: (key, range) =>
      call(
        "get",
        key,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
        () => storage.get(key, range === undefined ? undefined : { range }),
        decodeBody
      ),
    head: (key) =>
      call(
        "head",
        key,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
        () => storage.head(key),
        decodeHead
      ),
    id: storage.id,
    presign: Option.map(
      Option.fromNullishOr(storage.presign),
      (presign) => (key, options) =>
        call(
          "presign",
          key,
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
          (signal) => presign.call(storage, key, { ...options, signal }),
          decodePresigned
        )
    ),
    put: (key, body, options) =>
      call(
        "put",
        key,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
        (signal) =>
          storage.put(key, body, { ...options, ifAbsent: true, signal }),
        decodePut
      ),
    url: (key, expiresIn) =>
      call(
        "url",
        key,
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the storage's Promise to tryPromise
        () =>
          storage.url(key, expiresIn === undefined ? undefined : { expiresIn }),
        decodeUrl
      ),
  };
};
