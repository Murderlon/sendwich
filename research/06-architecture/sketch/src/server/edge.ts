import { Effect } from "effect";
import type { Layer } from "effect";
import { PuppyError, toPublic } from "./errors.js";
import type { CoreError, PublicError } from "./errors.js";
import type { CoreServices } from "./services.js";

type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: PublicError };
export function toPromise<A>(
  program: Effect.Effect<A, CoreError, CoreServices>,
  layer: Layer.Layer<CoreServices>,
  signal?: AbortSignal,
): Promise<A> {
  // TODO This is the only runner, and the only place a CoreError becomes a public error, through the toPublic table.
  // TODO The rest of puppy/server never constructs PuppyError or RefError. fetch, serve, all files methods and VerifiedFile.delete close over it.
  // TODO Interruption from the caller's signal rejects with the documented AbortError, not a PuppyError.
  const outcome = program.pipe(
    Effect.match({
      onFailure: (error): Outcome<A> => ({ ok: false, error: toPublic(error) }),
      onSuccess: (value): Outcome<A> => ({ ok: true, value }),
    }),
    Effect.catchDefect((defect) =>
      Effect.succeed<Outcome<A>>({
        ok: false,
        error: new PuppyError("server", "puppy failed unexpectedly", { cause: defect }),
      }),
    ),
  );
  return Effect.runPromise(Effect.provide(outcome, layer), signal ? { signal } : undefined).then(
    (result) => {
      if (!result.ok) throw result.error;
      return result.value;
    },
  );
}
