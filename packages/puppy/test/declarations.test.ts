// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test runs the TypeScript compiler as an app's build would
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test writes a throwaway app that installs puppy
import * as fs from "node:fs";
import { tmpdir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test finds the package, its dist and the compiler on disk
import path from "node:path";

import * as Schema from "effect/Schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const packageDirectory = path.resolve(import.meta.dirname, "..");

const compiler = path.resolve(packageDirectory, "../../node_modules/.bin/tsc");

const manifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ exports: Schema.Record(Schema.String, Schema.Unknown) })
  )
)(fs.readFileSync(path.join(packageDirectory, "package.json"), "utf-8"));

const app = fs.mkdtempSync(path.join(tmpdir(), "puppy-declarations-"));

const modified = (file: string) => fs.statSync(file).mtimeMs;

const staleDist = () => {
  const sources = fs
    .readdirSync(path.join(packageDirectory, "src"), {
      recursive: true,
      withFileTypes: true,
    })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));

  const newest =
    sources
      .toSorted((left, right) => modified(left) - modified(right))
      .at(-1) ?? packageDirectory;

  const built = Object.keys(manifest.exports).map((entry) =>
    path.join(packageDirectory, "dist", entry.slice(2), "index.d.ts")
  );

  const stale = built.find(
    (file) => !fs.existsSync(file) || modified(file) < modified(newest)
  );

  return stale === undefined
    ? null
    : `${path.relative(packageDirectory, stale)} is missing or older than ${path.relative(packageDirectory, newest)}. This test typechecks the built declarations, so run pnpm build first, or run pnpm test, which builds before it tests.`;
};

beforeAll(() => {
  const stale = staleDist();

  if (stale !== null) {
    throw new Error(stale);
  }
});

afterAll(() => {
  fs.rmSync(app, { force: true, recursive: true });
});

const typecheckApp = () => {
  fs.mkdirSync(path.join(app, "node_modules"));
  fs.symlinkSync(packageDirectory, path.join(app, "node_modules/puppy"));
  fs.writeFileSync(
    path.join(app, "app.ts"),
    Object.keys(manifest.exports)
      .map(
        (entry, index) =>
          `export * as entry${index} from "puppy/${entry.slice(2)}";\n`
      )
      .join("")
  );
  fs.writeFileSync(
    path.join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        lib: ["ES2022", "DOM"],
        module: "NodeNext",
        noEmit: true,
        skipLibCheck: false,
        strict: true,
        target: "ES2022",
        types: [],
      },
      files: ["app.ts"],
    })
  );

  const { status, stdout } = spawnSync(compiler, ["-p", app, "--listFiles"], {
    encoding: "utf-8",
  });

  const lines = stdout.split("\n").filter((line) => line.length > 0);

  const ownFile = (file: string) =>
    file.startsWith(path.join(packageDirectory, "dist")) ||
    file === path.join(app, "app.ts") ||
    path.basename(file).startsWith("lib.");

  return {
    errors: lines.filter((line) => !path.isAbsolute(line)),
    foreign: lines
      .filter((line) => path.isAbsolute(line) && !ownFile(line))
      .map((file) => path.relative(packageDirectory, file)),
    status,
  };
};

describe("published declarations", () => {
  it("typecheck in an app with skipLibCheck off, lib ES2022 and DOM, and no @types/node, and load no declarations outside puppy", () => {
    expect(typecheckApp()).toStrictEqual({
      errors: [],
      foreign: [],
      status: 0,
    });
  });
});
