// @effect-diagnostics-next-line nodeBuiltinImport:off -- Vitest setup runs Docker Compose as a Node tooling boundary
import { execFileSync } from "node:child_process";

import * as Effect from "effect/Effect";

const compose = (...args: string[]) =>
  Effect.sync(() =>
    execFileSync(
      "docker",
      [
        "compose",
        "--project-name",
        `sendwich-s3-${process.pid}`,
        "--file",
        `${import.meta.dirname}/compose.minio.yaml`,
        ...args,
      ],
      { stdio: "inherit", timeout: 120_000 }
    )
  );

export default function setup(): (() => void) | undefined {
  if (process.env.SENDWICH_MINIO !== "1") {
    return undefined;
  }

  const down = compose("down", "--remove-orphans", "--volumes");

  const teardown = () => {
    Effect.runSync(down);
  };

  return Effect.runSync(
    Effect.gen(function* startMinio() {
      yield* compose("up", "-d", "--wait");
      yield* compose(
        "exec",
        "-T",
        "minio",
        "mc",
        "mb",
        "--ignore-existing",
        "local/sendwich"
      );
      yield* compose(
        "exec",
        "-T",
        "minio",
        "mc",
        "admin",
        "user",
        "add",
        "local",
        "stsuser",
        "stspassword123"
      );
      yield* compose(
        "exec",
        "-T",
        "minio",
        "mc",
        "admin",
        "policy",
        "attach",
        "local",
        "readwrite",
        "--user",
        "stsuser"
      );

      return teardown;
    }).pipe(Effect.onError(() => down))
  );
}
