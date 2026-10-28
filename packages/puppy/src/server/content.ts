import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { TokenFile } from "#protocol";
import { lookupType, sniff, sniffLength } from "#protocol";

import type { BodyFault, RejectionCode } from "./failures.js";
import {
  BodyTooLarge,
  HostRefusedBody,
  ShortBody,
  StorageFailure,
  TypeMismatch,
} from "./failures.js";
import type { PutOutcome, StoragePort } from "./services.js";
import type { ObjectHead } from "./storage.js";
import type { Grant } from "./tickets.js";

export interface Bytes {
  readonly size: number;
  readonly type: TokenFile["type"];
}

export type Verdict =
  | { readonly status: "stored"; readonly bytes: Bytes }
  | { readonly status: "rejected"; readonly code: RejectionCode };

interface CheckedBody {
  readonly body: ReadableStream<Uint8Array>;
  readonly fault: Effect.Effect<Option.Option<BodyFault>>;
}

const stored = (file: TokenFile): Verdict => ({
  bytes: { size: file.size, type: file.type },
  status: "stored",
});

const rejected = (code: RejectionCode): Verdict => ({
  code,
  status: "rejected",
});

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  let length = 0;

  for (const chunk of chunks) {
    length += chunk.byteLength;
  }

  const bytes = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
};

const windowFor = (file: TokenFile): number =>
  Option.match(lookupType(file.type), {
    onNone: () => 0,
    onSome: (known) => Math.min(sniffLength(known), file.size),
  });

const sniffs = (file: TokenFile, head: Uint8Array): boolean =>
  Option.exists(
    sniff(head.subarray(0, windowFor(file)), file.size),
    (known) => known.type === file.type
  );

const openReader = (body: ReadableStream<Uint8Array> | null) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      (body ?? Stream.toReadableStream(Stream.empty)).getReader()
    ),
    (reader) =>
      Effect.tryPromise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the reader's Promise to tryPromise
        () => reader.cancel()
      ).pipe(Effect.ignore)
  );

const checkedBody = Effect.fnUntraced(function* checkBody(
  file: TokenFile,
  body: ReadableStream<Uint8Array> | null
): Effect.fn.Return<
  CheckedBody,
  TypeMismatch | ShortBody | HostRefusedBody,
  Scope.Scope
> {
  const reader = yield* openReader(body);
  const fault = yield* Ref.make(Option.none<BodyFault>());
  const ahead: Uint8Array[] = [];
  let read = 0;
  let received = 0;

  const readSource = Effect.tryPromise({
    catch: (cause) =>
      Predicate.hasProperty(cause, "status") && cause.status === 413
        ? new HostRefusedBody({
            reason: cause instanceof Error ? cause.message : "it answered 413.",
          })
        : new ShortBody({ expected: file.size, received: read }),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the reader's Promise to tryPromise
    try: () => reader.read(),
  }).pipe(
    Effect.map((chunk) =>
      chunk.done ? Option.none<Uint8Array>() : Option.some(chunk.value)
    ),
    Effect.tap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (chunk) =>
          Effect.sync(() => {
            read += chunk.byteLength;
          }),
      })
    )
  );

  const window = windowFor(file);

  yield* Effect.whileLoop({
    body: () =>
      readSource.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ShortBody({ expected: file.size, received: read })
              ),
            onSome: Effect.succeed,
          })
        )
      ),
    step: (chunk) => {
      ahead.push(chunk);
    },
    while: () => read < window,
  });

  if (!sniffs(file, concat(ahead))) {
    return yield* new TypeMismatch({ declared: file.type });
  }

  const record = (problem: BodyFault) =>
    Ref.set(fault, Option.some(problem)).pipe(
      Effect.andThen(Effect.fail(problem))
    );

  const next: Effect.Effect<
    Option.Option<Uint8Array>,
    BodyFault
  > = Effect.suspend(() => {
    const queued = ahead.shift();

    return queued === undefined ? readSource : Effect.succeedSome(queued);
  }).pipe(
    Effect.catchTags({ HostRefusedBody: record, ShortBody: record }),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          received < file.size
            ? record(new ShortBody({ expected: file.size, received }))
            : Effect.succeedNone,
        onSome: (chunk) => {
          received += chunk.byteLength;

          return received > file.size
            ? record(new BodyTooLarge({ limit: file.size }))
            : Effect.succeedSome(chunk);
        },
      })
    )
  );

  const guarded = Stream.paginate<Uint8Array | null, Uint8Array, BodyFault>(
    null,
    (held) =>
      next.pipe(
        Effect.map(
          (following) => [Array.fromNullishOr(held), following] as const
        )
      )
  );

  return { body: Stream.toReadableStream(guarded), fault: Ref.get(fault) };
});

export const readCapped = <TooLarge, Unreadable>(
  source: ReadableStream<Uint8Array> | null,
  cap: number,
  failures: { readonly tooLarge: TooLarge; readonly unreadable: Unreadable }
): Effect.Effect<Uint8Array, TooLarge | Unreadable> => {
  let size = 0;

  return Stream.fromReadableStream({
    evaluate: () => source ?? Stream.toReadableStream(Stream.empty),
    onError: () => failures.unreadable,
  }).pipe(
    Stream.mapEffect((chunk: Uint8Array) => {
      size += chunk.byteLength;

      return size > cap
        ? Effect.fail(failures.tooLarge)
        : Effect.succeed(chunk);
    }),
    Stream.mkUint8Array
  );
};

export const publishHandler = (
  store: StoragePort,
  grant: Pick<Grant, "file" | "id" | "key">,
  body: ReadableStream<Uint8Array> | null
): Effect.Effect<
  Verdict | Extract<PutOutcome, "exists">,
  TypeMismatch | BodyFault | StorageFailure
> =>
  Effect.scoped(
    Effect.gen(function* publish() {
      const checked = yield* checkedBody(grant.file, body);

      const outcome = yield* store
        .put(grant.key, checked.body, {
          size: grant.file.size,
          type: grant.file.type,
          uploadId: grant.id,
        })
        .pipe(
          Effect.catchTag("StorageFailure", (failure) =>
            checked.fault.pipe(
              Effect.flatMap((problem) =>
                Effect.fail(Option.getOrElse(problem, () => failure))
              )
            )
          )
        );

      if (outcome === "exists") {
        return outcome;
      }

      return Option.match(yield* checked.fault, {
        onNone: () => stored(grant.file),
        onSome: (problem) =>
          rejected(
            Match.valueTags(problem, {
              BodyTooLarge: (): RejectionCode => "too_large",
              HostRefusedBody: (): RejectionCode => "too_large",
              ShortBody: (): RejectionCode => "bad_input",
            })
          ),
      });
    })
  );

export const verifyObject = (
  store: StoragePort,
  grant: Grant,
  head: ObjectHead
): Effect.Effect<Verdict, StorageFailure> =>
  Effect.scoped(
    Effect.gen(function* verify() {
      const { file } = grant;

      if (head.size !== file.size) {
        return rejected(head.size > file.size ? "too_large" : "bad_input");
      }

      if (
        !Option.exists(
          lookupType(head.type),
          (known) => known.type === file.type
        )
      ) {
        return rejected("invalid_type");
      }

      const object = yield* store.get(grant.key, {
        end: Math.max(windowFor(file) - 1, 0),
        start: 0,
      });

      if (object === null) {
        return yield* new StorageFailure({
          cause: "the object disappeared while puppy verified it",
          key: grant.key,
          operation: "get",
          storageId: store.id,
        });
      }

      const prefix = yield* checkedBody(file, object.body).pipe(
        Effect.as(true),
        Effect.catchTags({
          HostRefusedBody: () => Effect.succeed(false),
          ShortBody: () => Effect.succeed(false),
          TypeMismatch: () => Effect.succeed(false),
        })
      );

      return prefix ? stored(file) : rejected("invalid_type");
    })
  );
