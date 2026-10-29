import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Hash from "effect/Hash";
import * as Stream from "effect/Stream";
import type { PresignOptions, PresignedUpload, Storage } from "puppy/server";

export interface BucketPut {
  readonly key: string;
  readonly status: number;
}

export interface Bucket {
  readonly storage: Storage;
  readonly handle: (request: Request) => Promise<Response>;
  readonly puts: readonly BucketPut[];
}

export interface BucketOptions {
  readonly origin: () => string;
  readonly secret?: string;
  readonly context?: Context.Context<never>;
}

export const uploadIdHeader = "x-bucket-upload-id";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "etag",
};

const signatureOf = (
  secret: string,
  key: string,
  size: number,
  type: string,
  uploadId: string,
  expires: number
) =>
  String(
    Hash.string(
      [secret, key, String(size), type, uploadId, String(expires)].join("\n")
    )
  );

const keyOf = (url: URL) =>
  url.pathname
    .replace(/^\/bucket\//u, "")
    .split("/")
    .map(decodeURIComponent)
    .join("/");

const preflight = (request: Request) =>
  new Response(null, {
    headers: {
      ...cors,
      "access-control-allow-headers":
        request.headers.get("access-control-request-headers") ?? "",
      "access-control-allow-methods": "PUT",
      "access-control-max-age": "600",
    },
    status: 204,
  });

const bodyOf = (body: ReadableStream<Uint8Array> | null) =>
  body === null
    ? Effect.succeed(new Uint8Array())
    : Stream.fromReadableStream({
        evaluate: () => body,
        onError: (cause) =>
          new Error("the bucket could not read the body", { cause }),
      }).pipe(Stream.mkUint8Array, Effect.orDie);

export const presigningStorage = (
  inner: Storage,
  { context = Context.empty(), origin, secret = "bucket-secret" }: BucketOptions
): Bucket => {
  const run = Effect.runPromiseWith(context);

  const puts: BucketPut[] = [];

  const presign = (
    key: string,
    { expiresIn, size, type, uploadId }: PresignOptions
  ): Effect.Effect<PresignedUpload> =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const expires = now + expiresIn * 1000;

        const url = new URL(
          `${origin()}/bucket/${key.split("/").map(encodeURIComponent).join("/")}`
        );

        url.searchParams.set("size", String(size));
        url.searchParams.set("type", type);
        url.searchParams.set("id", uploadId);
        url.searchParams.set("expires", String(expires));
        url.searchParams.set(
          "sig",
          signatureOf(secret, key, size, type, uploadId, expires)
        );

        return {
          headers: {
            "content-type": type,
            "if-none-match": "*",
            [uploadIdHeader]: uploadId,
          },
          method: "PUT",
          url: url.href,
        };
      })
    );

  const put = (request: Request): Effect.Effect<Response> =>
    Effect.gen(function* receivePut() {
      const url = new URL(request.url);
      const key = keyOf(url);

      const answer = (status: number, message: string | null) => {
        puts.push({ key, status });

        return new Response(message, { headers: cors, status });
      };

      const size = Number(url.searchParams.get("size"));
      const type = url.searchParams.get("type") ?? "";
      const uploadId = url.searchParams.get("id") ?? "";
      const expires = Number(url.searchParams.get("expires"));

      if (
        url.searchParams.get("sig") !==
        signatureOf(secret, key, size, type, uploadId, expires)
      ) {
        return answer(403, "SignatureDoesNotMatch");
      }

      if ((yield* Clock.currentTimeMillis) > expires) {
        return answer(403, "Request has expired");
      }

      if (
        request.headers.get("content-type") !== type ||
        request.headers.get(uploadIdHeader) !== uploadId
      ) {
        return answer(
          403,
          "The request headers differ from the signed headers"
        );
      }

      if (request.headers.get("content-length") !== String(size)) {
        return answer(
          403,
          `The Content-Length ${request.headers.get("content-length") ?? "(none)"} differs from the signed size ${size}`
        );
      }

      if (request.headers.get("if-none-match") !== "*") {
        return answer(403, "If-None-Match: * is required");
      }

      const body = yield* bodyOf(request.body);

      if (body.byteLength !== size) {
        return answer(
          400,
          `IncompleteBody: ${body.byteLength} of ${size} bytes arrived`
        );
      }

      const outcome = yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the inner storage's Promise to Effect
        () =>
          inner.put(key, Stream.toReadableStream(Stream.make(body)), {
            ifAbsent: true,
            signal: new AbortController().signal,
            size,
            type,
            uploadId,
          })
      );

      if (outcome === "exists") {
        return answer(412, "PreconditionFailed");
      }

      puts.push({ key, status: 200 });

      return new Response(null, {
        headers: { ...cors, etag: `"${Hash.array(body)}"` },
        status: 200,
      });
    });

  const handle = (request: Request): Effect.Effect<Response> => {
    switch (request.method) {
      case "OPTIONS": {
        return Effect.succeed(preflight(request));
      }

      case "PUT": {
        return put(request);
      }

      default: {
        return Effect.succeed(
          new Response("MethodNotAllowed", { headers: cors, status: 405 })
        );
      }
    }
  };

  return {
    handle: flow(handle, run),
    puts,
    storage: { ...inner, presign: flow(presign, run) },
  };
};
