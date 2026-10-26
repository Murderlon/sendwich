import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { Json } from "#protocol";
import { checkFile, tokenPayload } from "#protocol";

import { publishHandler } from "./content.js";
import type { StorageKey } from "./domain.js";
import { storageKey } from "./domain.js";
import { toPromise } from "./edge.js";
import type { CoreError, StorageFailure } from "./failures.js";
import {
  BadRequest,
  FileRefused,
  KeyTaken,
  RefCount,
  RefRejected,
  UploadRejected,
} from "./failures.js";
import { completed, isReserved } from "./receipts.js";
import type { CoreRoute, CoreRouter } from "./route.js";
import type { CoreServices, Hmac } from "./services.js";
import { newUploadId, storagePort } from "./services.js";
import { openRef } from "./tickets.js";
import type {
  FilesApi,
  FormValue,
  StoredFile,
  UploadBody,
  UrlExpiry,
  VerifiedFile,
} from "./types.js";

export interface VerifiedRef extends StoredFile {
  readonly id: string;
  readonly claims: Json;
}

interface SizedBody {
  readonly size: number;
  readonly stream: ReadableStream<Uint8Array>;
}

const decodeKey = Schema.decodeUnknownResult(storageKey);

const decodeTypeName = Schema.decodeUnknownResult(
  tokenPayload.fields.file.fields.type
);

const parseKey = (key: string): Effect.Effect<StorageKey, BadRequest> =>
  Result.match(decodeKey(key), {
    onFailure: (error) =>
      Effect.fail(new BadRequest({ field: "key", reason: error.message })),
    onSuccess: Effect.succeed,
  });

const unitSeconds = new Map([
  ["s", 1],
  ["m", 60],
  ["h", 3600],
  ["d", 86_400],
]);

const textSeconds = (text: string): number => {
  const groups = /^(?<count>\d+)(?<unit>[smhd])$/u.exec(text)?.groups;

  return (
    Number(groups?.count) * (unitSeconds.get(groups?.unit ?? "") ?? Number.NaN)
  );
};

const expirySeconds = (
  expiresIn: UrlExpiry | undefined
): Effect.Effect<number | undefined, BadRequest> => {
  if (expiresIn === undefined) {
    return Effect.undefined;
  }

  const seconds = Predicate.isNumber(expiresIn)
    ? expiresIn
    : textSeconds(expiresIn);

  return Number.isSafeInteger(seconds) && seconds > 0
    ? Effect.succeed(seconds)
    : Effect.fail(
        new BadRequest({
          field: "expiresIn",
          reason: `expiresIn ${JSON.stringify(expiresIn)} is not a duration. Pass whole seconds such as 300, or a duration such as "30s", "5m", "1h" or "7d".`,
        })
      );
};

export const verifyRef = (
  router: CoreRouter,
  route: CoreRoute,
  value: FormValue | null
): Effect.Effect<VerifiedRef, RefRejected | StorageFailure, Hmac> =>
  Effect.gen(function* verifyUpload() {
    if (value === null || value === "") {
      return yield* new RefRejected({ code: "missing" });
    }

    if (!Predicate.isString(value)) {
      return yield* new RefRejected({ code: "invalid" });
    }

    const ref = yield* openRef(router, value);

    if (ref.route !== route.name) {
      return yield* new RefRejected({ code: "wrong_route" });
    }

    const store = storagePort(route.storage);
    const done = yield* completed(store, ref.id);
    const head = yield* store.head(ref.key);

    const facts = Option.getOrNull(done)?.bytes;

    if (
      facts === undefined ||
      head?.uploadId !== ref.id ||
      head.size !== facts.size ||
      head.type !== facts.type
    ) {
      return yield* new RefRejected({ code: "invalid" });
    }

    return {
      claims: ref.claims,
      id: ref.id,
      key: ref.key,
      size: facts.size,
      type: facts.type,
      url: yield* store.url(ref.key),
    };
  });

const verifyRefs = (
  router: CoreRouter,
  route: CoreRoute,
  values: readonly FormValue[],
  options: { readonly min?: number; readonly max?: number }
): Effect.Effect<
  readonly VerifiedRef[],
  RefCount | RefRejected | StorageFailure,
  Hmac
> => {
  const min = options.min ?? 0;
  const max = options.max ?? Number.POSITIVE_INFINITY;

  return values.length < min || values.length > max
    ? Effect.fail(new RefCount({ max, min, received: values.length }))
    : Effect.all(values.map((value) => verifyRef(router, route, value)));
};

const bodyUnreadable = () =>
  new BadRequest({
    field: "body",
    reason:
      "The body stream failed before it ended. Pass a body that can be read to the end.",
  });

const bufferedUnder = (
  source: ReadableStream<Uint8Array> | null,
  cap: number,
  tooLarge: FileRefused
): Effect.Effect<SizedBody, BadRequest | FileRefused> => {
  let size = 0;

  return Stream.fromReadableStream({
    evaluate: () => source ?? Stream.toReadableStream(Stream.empty),
    onError: bodyUnreadable,
  }).pipe(
    Stream.mapEffect((chunk: Uint8Array) => {
      size += chunk.byteLength;

      return size > cap ? Effect.fail(tooLarge) : Effect.succeed(chunk);
    }),
    Stream.mkUint8Array,
    Effect.map((bytes) => ({
      size: bytes.byteLength,
      stream: Stream.toReadableStream(Stream.make(bytes)),
    }))
  );
};

const sizedBody = (
  body: UploadBody,
  cap: number,
  tooLarge: FileRefused
): Effect.Effect<SizedBody, BadRequest | FileRefused> => {
  const known = (size: number, stream: ReadableStream<Uint8Array>) =>
    size > cap ? Effect.fail(tooLarge) : Effect.succeed({ size, stream });

  if (body instanceof Blob) {
    return known(body.size, body.stream());
  }

  if (body instanceof Uint8Array) {
    return known(body.byteLength, Stream.toReadableStream(Stream.make(body)));
  }

  return bufferedUnder(
    body instanceof Response ? body.body : body,
    cap,
    tooLarge
  );
};

const sdkPut = (
  route: CoreRoute,
  key: string,
  body: UploadBody,
  type: string
): Effect.Effect<StoredFile, CoreError, CoreServices> =>
  Effect.gen(function* putFile() {
    const safeKey = yield* parseKey(key);

    const accepted = yield* Result.match(
      checkFile(route.definition.restrictions, { size: 0, type }).pipe(
        Result.flatMap(({ known, rule }) =>
          Result.map(decodeTypeName(known.type), (name) => ({
            ext: known.ext,
            maxSize: rule.maxSize,
            type: name,
          }))
        )
      ),
      {
        onFailure: () =>
          Effect.fail(
            new FileRefused({
              code: "invalid_type",
              field: "type",
              reason: `Route "${route.name}" does not accept ${type}. Put a file of an accepted type.`,
            })
          ),
        onSuccess: Effect.succeed,
      }
    );

    const cap = accepted.maxSize;

    const sized = yield* sizedBody(
      body,
      cap,
      new FileRefused({
        code: "too_large",
        field: "body",
        reason: `The body is over the ${cap}-byte limit of route "${route.name}" for ${accepted.type}. Put a smaller file.`,
      })
    );

    const store = storagePort(route.storage);

    if (yield* isReserved(store, safeKey)) {
      return yield* new KeyTaken({ key: safeKey });
    }

    const outcome = yield* publishHandler(
      store,
      {
        file: {
          ext: accepted.ext,
          meta: {},
          name: safeKey,
          relativePath: null,
          size: sized.size,
          type: accepted.type,
        },
        id: yield* newUploadId,
        key: safeKey,
      },
      sized.stream
    );

    if (outcome === "exists") {
      return yield* new KeyTaken({ key: safeKey });
    }

    if (outcome.status === "rejected") {
      return yield* new UploadRejected({ code: outcome.code });
    }

    return {
      key: safeKey,
      size: outcome.bytes.size,
      type: outcome.bytes.type,
      url: yield* store.url(safeKey),
    };
  });

const routeFiles = (
  router: CoreRouter,
  route: CoreRoute,
  layer: Layer.Layer<CoreServices>
): FilesApi<Json> => {
  const store = storagePort(route.storage);

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and run only hands the edge's Promise to the public files API
  const run = <A>(program: Effect.Effect<A, CoreError, CoreServices>) =>
    toPromise(program, layer);

  const remove = flow(
    (key: string) =>
      parseKey(key).pipe(Effect.flatMap((safeKey) => store.delete(safeKey))),
    run
  );

  const withDelete = (file: VerifiedRef): VerifiedFile<Json> => ({
    ...file,
    delete: flow(() => file.key, remove),
  });

  return Object.freeze({
    delete: remove,
    head: flow(
      (key: string) =>
        parseKey(key).pipe(
          Effect.flatMap(store.head),
          Effect.map((head) =>
            head === null ? null : { size: head.size, type: head.type }
          )
        ),
      run
    ),
    put: flow(
      (key: string, body: UploadBody, options: { readonly type: string }) =>
        sdkPut(route, key, body, options.type),
      run
    ),
    url: flow(
      (key: string, options?: { readonly expiresIn?: UrlExpiry }) =>
        Effect.all([parseKey(key), expirySeconds(options?.expiresIn)]).pipe(
          Effect.flatMap(([safeKey, seconds]) => store.url(safeKey, seconds))
        ),
      run
    ),
    verify: flow(
      (value: FormValue | null) =>
        verifyRef(router, route, value).pipe(Effect.map(withDelete)),
      run
    ),
    verifyAll: flow(
      (
        values: readonly FormValue[],
        options: { readonly min?: number; readonly max?: number }
      ) =>
        verifyRefs(router, route, values, options).pipe(
          Effect.map((files) => files.map(withDelete))
        ),
      run
    ),
  });
};

export const filesApi = (
  router: CoreRouter,
  layer: Layer.Layer<CoreServices>
): Readonly<Record<string, FilesApi<Json>>> =>
  Object.freeze(
    Object.fromEntries(
      [...router.routes.values()].map((route) => [
        route.name,
        routeFiles(router, route, layer),
      ])
    )
  );
