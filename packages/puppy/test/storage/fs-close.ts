// @effect-diagnostics-next-line nodeBuiltinImport:off -- this fixture injects a failure at the Node file-close boundary
import fs from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const open = fs.open.bind(fs);

// oxlint-disable-next-line typescript/promise-function-async -- this fixture replaces the Node Promise boundary over Effect
fs.open = (...args) =>
  Effect.runPromise(
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- this thunk hands the real Node open Promise to Effect
      () => open(...args)
    ).pipe(
      Effect.map((file) => {
        const close = file.close.bind(file);

        // oxlint-disable-next-line typescript/promise-function-async -- this fixture replaces the Node Promise boundary over Effect
        file.close = () =>
          Effect.runPromise(
            Effect.promise(close).pipe(
              Effect.tap(() =>
                Effect.sync(() => process.stdout.write("close failed\n"))
              ),
              Effect.andThen(Effect.die(new Error("close failed")))
            )
          );

        return file;
      })
    )
  );

syncBuiltinESMExports();

registerHooks({
  resolve: (specifier, context, next) =>
    next(
      context.parentURL?.includes("/packages/puppy/src/") === true &&
        specifier.startsWith(".") &&
        specifier.endsWith(".js")
        ? specifier.replace(/\.js$/u, ".ts")
        : specifier,
      context
    ),
});

void Effect.runPromise(
  Effect.gen(function* failedClose() {
    const { fsStorage } = yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- this fixture imports source after installing Node resolution hooks
      () => import("puppy/storage/fs")
    );

    const storage = fsStorage({ directory: process.argv[2] ?? "" });

    const result = yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- this fixture calls the public Promise storage boundary
      () =>
        storage.put(
          "file.png",
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error("body failed"));
            },
          }),
          {
            ifAbsent: true,
            signal: new AbortController().signal,
            size: 12,
            type: "image/png",
            uploadId: "failed-upload",
          }
        )
    ).pipe(Effect.exit);

    if (Exit.isFailure(result)) {
      process.stdout.write(`${Cause.pretty(result.cause)}\n`);
    }
  })
);
