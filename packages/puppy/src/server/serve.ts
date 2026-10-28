import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { lookupType, servesInline } from "#protocol";

import type { Bytes } from "./content.js";
import { storageKey } from "./domain.js";
import { logRedacted } from "./edge.js";
import type { HookError } from "./failures.js";
import { StorageFailure } from "./failures.js";
import { isWitnessed, reservation, witnessedBytes } from "./receipts.js";
import type { CoreRouter, Mount } from "./route.js";
import type { StoragePort } from "./services.js";
import { invokeUser, storagePort } from "./services.js";

type Span =
  | { readonly kind: "whole" }
  | { readonly kind: "part"; readonly start: number; readonly end: number }
  | { readonly kind: "unsatisfiable" };

const safeHeaders = {
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
};

const refusalHeaders = { ...safeHeaders, "cache-control": "no-store" };

const status = (
  code: 404 | 416,
  headers: Readonly<Record<string, string>> = {}
) =>
  new Response(null, {
    headers: { ...refusalHeaders, ...headers },
    status: code,
  });

const notFound = () => status(404);

const isTrue = Schema.is(Schema.Literal(true));

export const mountOf = (
  router: CoreRouter,
  request: Request
): Option.Option<Mount> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Option.none();
  }

  const { pathname } = new URL(request.url);

  return Option.fromNullishOr(
    router.mounts.find(
      ({ path }) => pathname === path || pathname.startsWith(`${path}/`)
    )
  );
};

const decodeKey = Schema.decodeUnknownOption(storageKey);

const decodePath = Option.liftThrowable(decodeURIComponent);

const keyIn = (mount: Mount, pathname: string) =>
  decodePath(pathname.slice(mount.path.length + 1)).pipe(
    Option.flatMap(decodeKey)
  );

const rangePattern = /^bytes=(?<first>\d*)-(?<last>\d*)$/u;

const spanOf = (header: string | null, size: number): Span => {
  const groups = rangePattern.exec(header ?? "")?.groups;
  const first = groups?.first ?? "";
  const last = groups?.last ?? "";

  if (first === "" && last === "") {
    return { kind: "whole" };
  }

  if (first === "") {
    const suffix = Number(last);

    return suffix === 0 || size === 0
      ? { kind: "unsatisfiable" }
      : { end: size - 1, kind: "part", start: Math.max(size - suffix, 0) };
  }

  const start = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);

  if (last !== "" && Number(last) < start) {
    return { kind: "whole" };
  }

  return start >= size
    ? { kind: "unsatisfiable" }
    : { end, kind: "part", start };
};

const matchesTag = (header: string | null, etag: string): boolean =>
  header !== null &&
  header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//u, ""))
    .some((tag) => tag === "*" || tag === etag);

const sliced = (
  store: StoragePort,
  key: string,
  body: ReadableStream<Uint8Array>,
  start: number,
  end: number
): ReadableStream<Uint8Array> =>
  Stream.fromReadableStream({
    evaluate: () => body,
    onError: (cause) =>
      new StorageFailure({ cause, key, operation: "get", storageId: store.id }),
  }).pipe(
    Stream.mapAccum(
      () => 0,
      (offset, chunk: Uint8Array) => {
        const next = offset + chunk.byteLength;

        const piece = chunk.subarray(
          Math.max(start - offset, 0),
          Math.max(end + 1 - offset, 0)
        );

        return [next, [{ last: next > end, piece }]] as const;
      }
    ),
    Stream.takeUntil(({ last }) => last),
    Stream.map(({ piece }) => piece),
    Stream.filter((piece) => piece.byteLength > 0),
    Stream.toReadableStream()
  );

const fileResponse = (
  request: Request,
  store: StoragePort,
  key: string,
  facts: Bytes,
  uploadId: string,
  isPublic: boolean
): Effect.Effect<Response, StorageFailure> =>
  Effect.gen(function* respondWithFile() {
    const etag = `"${uploadId}"`;
    const inline = Option.exists(lookupType(facts.type), servesInline);

    const headers = {
      ...safeHeaders,
      "accept-ranges": "bytes",
      "cache-control": isPublic ? "no-cache" : "private, no-cache",
      "content-disposition": inline ? "inline" : "attachment",
      etag,
    };

    if (matchesTag(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { headers, status: 304 });
    }

    const span = spanOf(request.headers.get("range"), facts.size);

    if (span.kind === "unsatisfiable") {
      return status(416, { "content-range": `bytes */${facts.size}` });
    }

    const part = span.kind === "part";
    const length = part ? span.end - span.start + 1 : facts.size;

    const sent = {
      headers: {
        ...headers,
        "content-length": String(length),
        "content-type": facts.type,
        ...(part && {
          "content-range": `bytes ${span.start}-${span.end}/${facts.size}`,
        }),
      },
      status: part ? 206 : 200,
    };

    if (request.method === "HEAD") {
      return new Response(null, sent);
    }

    const object = yield* store.get(key);

    if (object === null) {
      return notFound();
    }

    if (!isWitnessed(object, uploadId, facts)) {
      yield* Effect.tryPromise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the stream's cancel Promise to tryPromise
        () => object.body.cancel()
      ).pipe(Effect.ignore);

      return notFound();
    }

    return new Response(
      part
        ? sliced(store, key, object.body, span.start, span.end)
        : object.body,
      sent
    );
  });

const lookup = (
  router: CoreRouter,
  mount: Mount,
  request: Request,
  context: Effect.Effect<unknown, HookError>
): Effect.Effect<Response, StorageFailure> =>
  Effect.gen(function* serveFile() {
    const key = keyIn(mount, new URL(request.url).pathname);

    if (Option.isNone(key)) {
      return notFound();
    }

    const store = storagePort(mount.storage);
    const grant = yield* reservation(store, key.value);

    const route = Option.flatMapNullishOr(grant, ({ route: name }) =>
      router.routes.get(name)
    );

    const rule = route.pipe(
      Option.flatMap(({ definition }) => definition.read)
    );

    if (
      Option.isNone(grant) ||
      Option.isNone(rule) ||
      Option.getOrUndefined(route)?.storage !== mount.storage
    ) {
      return notFound();
    }

    const facts = yield* witnessedBytes(store, grant.value.id, key.value);

    if (Option.isNone(facts)) {
      return notFound();
    }

    const access = rule.value;
    const isPublic = access === "public";

    const allowed =
      access === "public" ||
      (yield* context.pipe(
        Effect.flatMap((resolved) =>
          invokeUser("read", access, {
            claims: grant.value.claims,
            context: resolved,
          })
        ),
        Effect.map(isTrue),
        Effect.catch((error) =>
          Effect.logError(Cause.fail(error)).pipe(Effect.as(false))
        )
      ));

    return allowed
      ? yield* fileResponse(
          request,
          store,
          key.value,
          facts.value,
          grant.value.id,
          isPublic
        )
      : notFound();
  });

export const serveEffect = (
  router: CoreRouter,
  mount: Mount,
  request: Request,
  context: Effect.Effect<unknown, HookError>
): Effect.Effect<Response> =>
  lookup(router, mount, request, context).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : logRedacted(cause).pipe(
            Effect.as(
              Response.json(
                {
                  code: "server",
                  message: "The file could not be read. Try again.",
                  retryable: true,
                },
                { headers: refusalHeaders, status: 500 }
              )
            )
          )
    )
  );
