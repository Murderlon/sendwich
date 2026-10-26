// @effect-diagnostics-next-line nodeBuiltinImport:off -- the crash fixture intercepts the real Node publication boundary
import fs from "node:fs/promises";
import { registerHooks, syncBuiltinESMExports } from "node:module";

import * as Effect from "effect/Effect";

fs.link = () => {
  process.kill(process.pid, "SIGKILL");

  throw new Error("SIGKILL did not stop the crash fixture");
};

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
  Effect.gen(function* crash() {
    const { fsStorage } = yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the crash fixture imports source after installing Node resolution hooks
      () => import("puppy/storage/fs")
    );

    const storage = fsStorage({ directory: process.argv[2] ?? "" });

    yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- this fixture calls the public Promise storage boundary
      () =>
        storage.put("file.png", new Blob(["crash bytes"]).stream(), {
          ifAbsent: true,
          signal: new AbortController().signal,
          size: 11,
          type: "image/png",
          uploadId: "crashed-upload",
        })
    );
  })
);
