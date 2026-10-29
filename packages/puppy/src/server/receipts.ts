import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import { absurd } from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import type { CompletedResponse, Json, TokenPayload } from "#protocol";
import { decodeJson, tokenPayload, toJson } from "#protocol";

import type { Bytes, Verdict } from "./content.js";
import { publishHandler, verifyObject } from "./content.js";
import type { BodyFault, HookError, TypeMismatch } from "./failures.js";
import {
  InvalidHookResult,
  InvalidStorageResult,
  ReceiptCollision,
  StorageFailure,
  UploadNotPresent,
  UploadRejected,
} from "./failures.js";
import type { CoreRoute, CoreRouter } from "./route.js";
import type { Hmac, StoragePort } from "./services.js";
import { invokeUser, storagePort } from "./services.js";
import type { ObjectHead } from "./storage.js";
import type { Grant } from "./tickets.js";
import { sealRef } from "./tickets.js";
import type { HookArgs } from "./types.js";

interface Complete {
  readonly bytes: Bytes;
  readonly result: Json;
}

type Step =
  | { readonly kind: "replay"; readonly complete: Complete }
  | { readonly kind: "finish"; readonly bytes: Bytes }
  | { readonly kind: "publish" };

export type UploadError =
  | StorageFailure
  | ReceiptCollision
  | UploadRejected
  | TypeMismatch
  | BodyFault
  | HookError;

const grantFields = ["version", "purpose", "issuedAt", "expiresAt"] as const;

const grant = tokenPayload.mapFields(Struct.omit(grantFields));

export const decodeGrant = Schema.decodeUnknownResult(grant);

export const grantOf = (payload: TokenPayload): Grant =>
  Struct.omit(payload, grantFields);

const bytes = Schema.Struct({
  size: tokenPayload.fields.file.fields.size,
  type: tokenPayload.fields.file.fields.type,
});

const manifest = Schema.Struct({ grant, version: Schema.Literal(1) });

const verdict = Schema.Union([
  Schema.Struct({
    bytes,
    status: Schema.Literal("stored"),
    version: Schema.Literal(1),
  }),
  Schema.Struct({
    code: Schema.Literals(["invalid_type", "too_large", "bad_input"]),
    status: Schema.Literal("rejected"),
    version: Schema.Literal(1),
  }),
]);

const complete = Schema.Struct({
  bytes,
  result: Schema.Json,
  version: Schema.Literal(1),
});

const manifestKey = (key: string) => `.puppy/receipts/${key}.json`;

const verdictKey = (id: string) => `.puppy/receipt-states/${id}/verdict.json`;

const completeKey = (id: string) => `.puppy/receipt-states/${id}/complete.json`;

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const read = <A>(
  store: StoragePort,
  key: string,
  schema: Schema.Codec<A, unknown>
): Effect.Effect<Option.Option<A>, StorageFailure> =>
  Effect.gen(function* readReceipt() {
    const object = yield* store.get(key);

    if (object === null) {
      return Option.none();
    }

    const text = yield* Stream.fromReadableStream({
      evaluate: () => object.body,
      onError: (cause) =>
        new StorageFailure({
          cause,
          key,
          operation: "get",
          storageId: store.id,
        }),
    }).pipe(
      Stream.mkUint8Array,
      Effect.map((body) => decoder.decode(body))
    );

    return yield* Result.match(decodeJson(schema)(text), {
      onFailure: (error) =>
        Effect.die(
          new InvalidStorageResult({
            key,
            operation: "get",
            reason: `the receipt object is not valid: ${error.message}`,
            storageId: store.id,
          })
        ),
      onSuccess: Effect.succeedSome,
    });
  });

const createOnce = <A>(
  store: StoragePort,
  owner: Grant,
  key: string,
  schema: Schema.Codec<A, unknown>,
  value: A
): Effect.Effect<A, StorageFailure> => {
  const body = encoder.encode(JSON.stringify(value));

  return store
    .put(key, Stream.toReadableStream(Stream.make(body)), {
      size: body.byteLength,
      type: "application/json",
      uploadId: owner.id,
    })
    .pipe(
      Effect.flatMap((outcome) =>
        outcome === "written"
          ? Effect.succeed(value)
          : read(store, key, schema).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.die(
                      new InvalidStorageResult({
                        key,
                        operation: "get",
                        reason:
                          "put reported an existing object that get cannot read, which breaks read-after-write consistency",
                        storageId: store.id,
                      })
                    ),
                  onSome: Effect.succeed,
                })
              )
            )
      )
    );
};

export const isReserved = (
  store: StoragePort,
  key: string
): Effect.Effect<boolean, StorageFailure> =>
  store.head(manifestKey(key)).pipe(Effect.map((head) => head !== null));

export const reservation = (
  store: StoragePort,
  key: string
): Effect.Effect<Option.Option<Grant>, StorageFailure> =>
  read(store, manifestKey(key), manifest).pipe(
    Effect.map(Option.map((reserved) => reserved.grant))
  );

export const isWitnessed = (
  object: ObjectHead | null,
  uploadId: string,
  facts: Bytes
): boolean =>
  object?.uploadId === uploadId &&
  object.size === facts.size &&
  object.type === facts.type;

export const witnessedBytes = (
  store: StoragePort,
  id: string,
  key: string
): Effect.Effect<Option.Option<Bytes>, StorageFailure> =>
  Effect.gen(function* readWitnessed() {
    const done = yield* read(store, completeKey(id), complete);
    const head = yield* store.head(key);

    return done.pipe(
      Option.map((found) => found.bytes),
      Option.filter((facts) => isWitnessed(head, id, facts))
    );
  });

export const claim = (
  route: CoreRoute,
  owner: Grant
): Effect.Effect<void, StorageFailure | ReceiptCollision> => {
  const store = storagePort(route.storage);
  const collision = () => new ReceiptCollision({ key: owner.key });

  return store.head(owner.key).pipe(
    Effect.filterOrFail((head) => head === null, collision),
    Effect.andThen(() =>
      createOnce(store, owner, manifestKey(owner.key), manifest, {
        grant: owner,
        version: 1,
      })
    ),
    Effect.filterOrFail(
      (reserved) => Equal.equals(reserved.grant, owner),
      collision
    ),
    Effect.asVoid
  );
};

const settle = (outcome: Verdict): Effect.Effect<Bytes, UploadRejected> =>
  outcome.status === "stored"
    ? Effect.succeed(outcome.bytes)
    : Effect.fail(new UploadRejected({ code: outcome.code }));

const record = (store: StoragePort, owner: Grant, observed: Verdict) =>
  createOnce(store, owner, verdictKey(owner.id), verdict, {
    ...observed,
    version: 1,
  }).pipe(Effect.flatMap(settle));

const adopt = (
  store: StoragePort,
  owner: Grant,
  head: ObjectHead | null
): Effect.Effect<Bytes, StorageFailure | ReceiptCollision | UploadRejected> =>
  head?.uploadId === owner.id
    ? verifyObject(store, owner, head).pipe(
        Effect.flatMap((observed) => record(store, owner, observed))
      )
    : Effect.fail(new ReceiptCollision({ key: owner.key }));

const resume = (
  store: StoragePort,
  owner: Grant
): Effect.Effect<Step, StorageFailure | ReceiptCollision | UploadRejected> =>
  Effect.gen(function* resumeUpload() {
    const reserved = yield* read(store, manifestKey(owner.key), manifest);

    if (!Option.exists(reserved, (found) => Equal.equals(found.grant, owner))) {
      return yield* new ReceiptCollision({ key: owner.key });
    }

    const done = yield* read(store, completeKey(owner.id), complete);

    if (Option.isSome(done)) {
      return { complete: done.value, kind: "replay" } as const;
    }

    const recorded = yield* read(store, verdictKey(owner.id), verdict);

    if (Option.isSome(recorded)) {
      return { bytes: yield* settle(recorded.value), kind: "finish" } as const;
    }

    const head = yield* store.head(owner.key);

    return head === null
      ? ({ kind: "publish" } as const)
      : ({ bytes: yield* adopt(store, owner, head), kind: "finish" } as const);
  });

export const hookArgs = (
  owner: Grant,
  facts: Bytes,
  url: string | null
): HookArgs<Json | undefined, Json, Json> => ({
  claims: owner.claims,
  file: {
    ext: owner.file.ext,
    id: owner.id,
    key: owner.key,
    meta: owner.file.meta,
    name: owner.file.name,
    size: facts.size,
    type: facts.type,
    url,
  },
  input: owner.input,
});

const finish = (
  route: CoreRoute,
  owner: Grant,
  stored: Bytes,
  request: Request
): Effect.Effect<Complete, StorageFailure | HookError> =>
  Effect.gen(function* finishUpload() {
    const store = storagePort(route.storage);
    const done = yield* read(store, completeKey(owner.id), complete);

    if (Option.isSome(done)) {
      return done.value;
    }

    const url = yield* store.url(owner.key);

    const result = yield* Option.match(route.definition.onUploaded, {
      onNone: () => Effect.succeed(null),
      onSome: (hook) =>
        invokeUser("onUploaded", hook, {
          ...hookArgs(owner, stored, url),
          request,
        }),
    });

    const normalized = yield* Option.match(toJson(result ?? null), {
      onNone: () =>
        Effect.die(
          new InvalidHookResult({
            reason:
              "onUploaded returned a value that JSON.stringify cannot serialize. Return plain objects, arrays, strings, numbers, booleans or null.",
            stage: "onUploaded",
          })
        ),
      onSome: Effect.succeed,
    });

    return yield* createOnce(store, owner, completeKey(owner.id), complete, {
      bytes: stored,
      result: normalized,
      version: 1,
    });
  });

export const upload = (
  route: CoreRoute,
  owner: Grant,
  request: Request
): Effect.Effect<Complete, UploadError> =>
  Effect.gen(function* uploadBytes() {
    const store = storagePort(route.storage);
    const step = yield* resume(store, owner);

    if (step.kind === "replay") {
      return step.complete;
    }

    if (step.kind === "finish") {
      return yield* finish(route, owner, step.bytes, request);
    }

    const published = yield* publishHandler(store, owner, request.body);

    const stored =
      published === "exists"
        ? yield* adopt(store, owner, yield* store.head(owner.key))
        : yield* record(store, owner, published);

    return yield* finish(route, owner, stored, request);
  });

export const completeDirect = (
  route: CoreRoute,
  owner: Grant,
  request: Request
): Effect.Effect<Complete, UploadError | UploadNotPresent> =>
  Effect.gen(function* completeUpload() {
    const store = storagePort(route.storage);
    const step = yield* resume(store, owner);

    switch (step.kind) {
      case "replay": {
        return step.complete;
      }

      case "finish": {
        return yield* finish(route, owner, step.bytes, request);
      }

      case "publish": {
        return yield* new UploadNotPresent({ key: owner.key });
      }

      default: {
        return absurd(step);
      }
    }
  });

export const respond = (
  router: CoreRouter,
  route: CoreRoute,
  owner: Grant,
  done: Complete
): Effect.Effect<CompletedResponse, StorageFailure, Hmac> =>
  Effect.gen(function* respondWith() {
    const url = yield* storagePort(route.storage).url(owner.key);

    const ref = yield* sealRef(router, {
      claims: owner.claims,
      id: owner.id,
      key: owner.key,
      route: owner.route,
      storageId: owner.storageId,
    });

    return { id: owner.id, key: owner.key, ref, result: done.result, url };
  });
