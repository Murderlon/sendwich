import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { acceptList, sizeBytes } from "#protocol";

import type { UploadFailure } from "./failure.js";
import { messageOf } from "./failure.js";
import type { PreparedFile } from "./strategy.js";

export const hook = Schema.declare(Predicate.isFunction, {
  expected: "a function",
});

export const atLeastOne = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const restrictionFields = {
  accept: Schema.optionalKey(acceptList),
  maxFiles: Schema.optionalKey(atLeastOne),
  maxSize: Schema.optionalKey(sizeBytes),
  timeout: Schema.optionalKey(atLeastOne),
};

type Problem = (detail: string) => UploadFailure;

export function called<A>(
  run: (signal: AbortSignal) => A | Promise<A>,
  problem: Problem
): Effect.Effect<A, UploadFailure>;
export function called<A, B>(
  run: (signal: AbortSignal) => B | Promise<B>,
  problem: Problem,
  expected: readonly [schema: Schema.Decoder<A>, detail: string]
): Effect.Effect<A, UploadFailure>;
export function called<A, B>(
  run: (signal: AbortSignal) => B | Promise<B>,
  problem: Problem,
  expected?: readonly [schema: Schema.Decoder<A>, detail: string]
) {
  const answer = Effect.tryPromise({
    catch: (cause) => problem(messageOf(cause)),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the option may answer with a value or a Promise
    try: (signal) => Promise.resolve(run(signal)),
  });

  if (expected === undefined) {
    return answer;
  }

  const [schema, detail] = expected;

  return answer.pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.mapError(() => problem(detail))
      )
    )
  );
}

const randomness = Crypto.make({
  digest: () =>
    Effect.die(new Error("puppy/client uses its Crypto only for random keys")),
  randomBytes: (size) =>
    globalThis.crypto.getRandomValues(new Uint8Array(size)),
});

export const randomKey = randomness.randomUUIDv4.pipe(Effect.orDie);

export const perFile = <A>() => {
  const known = new WeakMap<File, Map<string, A>>();

  const find = ({ file, id }: PreparedFile<unknown>) =>
    Option.fromUndefinedOr(known.get(file)?.get(id));

  const get = <E>(
    prepared: PreparedFile<unknown>,
    make: Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    Effect.suspend(() =>
      Option.match(find(prepared), {
        onNone: () =>
          make.pipe(
            Effect.tap((value) =>
              Effect.sync(() => {
                const ids = known.get(prepared.file) ?? new Map<string, A>();

                known.set(prepared.file, ids.set(prepared.id, value));
              })
            )
          ),
        onSome: Effect.succeed,
      })
    );

  const forget = ({ file, id }: PreparedFile<unknown>) =>
    Effect.sync(() => {
      known.get(file)?.delete(id);
    });

  return { find, forget, get };
};
