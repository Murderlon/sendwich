import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { CryptoFailure } from "./failures.js";

export class Hmac extends Context.Service<
  Hmac,
  {
    readonly sign: (
      secret: string,
      message: Uint8Array<ArrayBuffer>
    ) => Effect.Effect<Uint8Array<ArrayBuffer>>;
    readonly verify: (
      secret: string,
      message: Uint8Array<ArrayBuffer>,
      signature: Uint8Array<ArrayBuffer>
    ) => Effect.Effect<boolean>;
  }
>()("puppy/server/Hmac") {}

const encoder = new TextEncoder();

const subtleCall = <A>(
  operation: CryptoFailure["operation"],
  call: () => Promise<A>
): Effect.Effect<A> =>
  Effect.tryPromise({
    catch: (cause) => new CryptoFailure({ cause, operation }),
    try: call,
  }).pipe(Effect.orDie);

export const webCryptoLayer = (host: typeof globalThis.crypto) => {
  const importKey = (secret: string, operation: CryptoFailure["operation"]) =>
    subtleCall(
      operation,
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
      () =>
        host.subtle.importKey(
          "raw",
          encoder.encode(secret),
          { hash: "SHA-256", name: "HMAC" },
          false,
          [operation]
        )
    );

  return Layer.succeed(Hmac, {
    sign: (secret, message) =>
      importKey(secret, "sign").pipe(
        Effect.flatMap((key) =>
          subtleCall(
            "sign",
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
            () => host.subtle.sign("HMAC", key, message)
          )
        ),
        Effect.map((signature) => new Uint8Array(signature))
      ),
    verify: (secret, message, signature) =>
      importKey(secret, "verify").pipe(
        Effect.flatMap((key) =>
          subtleCall(
            "verify",
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the Web Crypto Promise to tryPromise
            () => host.subtle.verify("HMAC", key, signature, message)
          )
        )
      ),
  });
};
