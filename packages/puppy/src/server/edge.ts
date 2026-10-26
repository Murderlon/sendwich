import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { PuppyError } from "./errors.js";
import type { CoreError, PublicError, UploadFailure } from "./failures.js";
import { toPublic } from "./failures.js";
import type { CoreServices } from "./services.js";

const redacted = (cause: unknown): PuppyError =>
  new PuppyError("server", undefined, { cause });

const publicError = (cause: Cause.Cause<CoreError>): PublicError =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => redacted(Cause.squash(cause)),
    onSome: toPublic,
  });

export const logRedacted = (
  cause: Cause.Cause<CoreError>
): Effect.Effect<void> => {
  if (Cause.hasInterruptsOnly(cause)) {
    return Effect.void;
  }

  const error = publicError(cause);

  return Cause.hasDies(cause) ||
    (error instanceof PuppyError &&
      error.code === "server" &&
      error.cause !== undefined)
    ? Effect.logError(cause)
    : Effect.void;
};

export const puppyError = (cause: Cause.Cause<UploadFailure>): PuppyError => {
  const error = publicError(cause);

  return error instanceof PuppyError ? error : redacted(error);
};

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and toPromise only hands Effect.runPromise's Promise to the public API
export const toPromise = <A>(
  program: Effect.Effect<A, CoreError, CoreServices>,
  layer: Layer.Layer<CoreServices>
): Promise<A> =>
  Effect.runPromise(
    program.pipe(
      Effect.tapCause(logRedacted),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.fail(publicError(cause))
      ),
      Effect.provide(layer)
    )
  );
