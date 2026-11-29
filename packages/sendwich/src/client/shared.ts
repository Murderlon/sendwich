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

export const requestFields = {
  credentials: Schema.optionalKey(
    Schema.Literals(["include", "omit", "same-origin"])
  ),
  headers: Schema.optionalKey(
    Schema.Union([Schema.Record(Schema.String, Schema.String), hook])
  ),
};

const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

export const jsonOf = (text: string): Option.Option<Schema.Json> =>
  text === "" ? Option.none() : decodeBody(text);

export const stringRecord = [
  Schema.Record(Schema.String, Schema.String),
  "it did not return an object of string values",
] as const;

type Problem = (detail: string) => UploadFailure;

export const headerRecord = (
  problem: Problem,
  ...layers: readonly Readonly<Record<string, string>>[]
) =>
  Effect.try({
    catch: () =>
      problem("a header name or value is not valid in an HTTP request"),
    try: (): Readonly<Record<string, string>> => {
      const headers = new Headers();

      for (const layer of layers) {
        for (const [name, value] of Object.entries(layer)) {
          headers.set(name, value);
        }
      }

      return Object.fromEntries(headers);
    },
  });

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

type StringRecord = Readonly<Record<string, string>>;

export const recordOption = <Context>(
  given:
    | StringRecord
    | ((
        context: NoInfer<Context> & { readonly signal: AbortSignal }
      ) => StringRecord | Promise<StringRecord>)
    | undefined,
  context: Context,
  problem: Problem
): Effect.Effect<StringRecord, UploadFailure> =>
  Predicate.isFunction(given)
    ? called((signal) => given({ ...context, signal }), problem, stringRecord)
    : Effect.succeed(given ?? {});

const hexOf = (byte: number) => byte.toString(16).padStart(2, "0");

export const aborted = (signal: AbortSignal) =>
  Effect.callback<AbortSignal>((resume) => {
    const abort = () => {
      resume(Effect.succeed(signal));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

export const randomKey = Effect.sync(() => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const versionNibble = 0x40;
  const variantBits = 0x80;

  bytes[6] = versionNibble + ((bytes[6] ?? 0) % 0x10);
  bytes[8] = variantBits + ((bytes[8] ?? 0) % 0x40);

  const hex = Array.from(bytes, hexOf).join("");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
});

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
