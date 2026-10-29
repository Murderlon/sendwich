import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Hash from "effect/Hash";
import type { PresignOptions, PresignedUpload, Storage } from "puppy/server";

export interface Bucket {
  readonly storage: Storage;
  readonly handle: (request: Request) => Promise<Response>;
}

export interface BucketOptions {
  readonly origin: () => string;
  readonly context?: Context.Context<never>;
}

const secret = "bucket-secret";

const uploadIdHeader = "x-bucket-upload-id";

const cors = { "access-control-allow-origin": "*" };

const signatureOf = (url: URL, key: string) =>
  String(
    Hash.string(
      [
        secret,
        key,
        ...["size", "type", "id", "expires"].map((name) =>
          url.searchParams.get(name)
        ),
      ].join("\n")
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

export const presigningStorage = (
  inner: Storage,
  { context = Context.empty(), origin }: BucketOptions
): Bucket => {
  const run = Effect.runPromiseWith(context);

  const presign = (
    key: string,
    { expiresIn, size, type, uploadId }: PresignOptions
  ): Effect.Effect<PresignedUpload> =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const url = new URL(
          `${origin()}/bucket/${key.split("/").map(encodeURIComponent).join("/")}`
        );

        url.searchParams.set("size", String(size));
        url.searchParams.set("type", type);
        url.searchParams.set("id", uploadId);
        url.searchParams.set("expires", String(now + expiresIn * 1000));
        url.searchParams.set("sig", signatureOf(url, key));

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
      const size = Number(url.searchParams.get("size"));
      const type = url.searchParams.get("type") ?? "";
      const uploadId = url.searchParams.get("id") ?? "";

      const refuse = (message: string) =>
        new Response(message, { headers: cors, status: 403 });

      if (url.searchParams.get("sig") !== signatureOf(url, key)) {
        return refuse("SignatureDoesNotMatch");
      }

      if (
        (yield* Clock.currentTimeMillis) >
        Number(url.searchParams.get("expires"))
      ) {
        return refuse("Request has expired");
      }

      if (
        request.headers.get("content-type") !== type ||
        request.headers.get(uploadIdHeader) !== uploadId ||
        request.headers.get("if-none-match") !== "*"
      ) {
        return refuse("The request headers differ from the signed headers");
      }

      if (request.headers.get("content-length") !== String(size)) {
        return refuse(
          `The Content-Length ${request.headers.get("content-length") ?? "(none)"} differs from the signed size ${size}`
        );
      }

      const outcome = yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the inner storage's Promise to Effect
        () =>
          inner.put(key, request.body ?? new Blob([]).stream(), {
            ifAbsent: true,
            signal: new AbortController().signal,
            size,
            type,
            uploadId,
          })
      );

      return outcome === "exists"
        ? new Response("PreconditionFailed", { headers: cors, status: 412 })
        : new Response(null, { headers: cors, status: 200 });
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
    storage: { ...inner, presign: flow(presign, run) },
  };
};
