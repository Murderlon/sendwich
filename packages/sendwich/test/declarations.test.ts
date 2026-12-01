// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test runs the TypeScript compiler as an app's build would
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test writes a throwaway app that installs sendwich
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

const bindings = new Set(["./react", "./svelte", "./vue"]);

const frameworkTypes = [
  "@babel/parser",
  "@babel/types",
  "@types/react",
  "@vue/compiler-core",
  "@vue/compiler-dom",
  "@vue/reactivity",
  "@vue/runtime-core",
  "@vue/runtime-dom",
  "@vue/shared",
  "csstype",
  "svelte",
  "vue",
];

const packageOf = (file: string) => {
  const [scope = "", name = ""] =
    file.split("node_modules/").at(-1)?.split("/") ?? [];

  return scope.startsWith("@") ? `${scope}/${name}` : scope;
};

const apps = fs.mkdtempSync(path.join(tmpdir(), "sendwich-declarations-"));

const modified = (file: string) => fs.statSync(file).mtimeMs;

beforeAll(() => {
  const newest = Math.max(
    ...fs
      .readdirSync(path.join(packageDirectory, "src"), {
        recursive: true,
        withFileTypes: true,
      })
      .filter((entry) => entry.isFile())
      .map((entry) => modified(path.join(entry.parentPath, entry.name)))
  );

  const stale = Object.keys(manifest.exports)
    .map((entry) => path.join("dist", entry.slice(2), "index.d.ts"))
    .filter((file) => {
      const built = path.join(packageDirectory, file);

      return !fs.existsSync(built) || modified(built) < newest;
    });

  if (stale.length > 0) {
    throw new Error(
      `${stale.join(", ")} must exist and be newer than src. This test typechecks the built declarations, so run pnpm build first, or run pnpm test, which builds before it tests.`
    );
  }
});

afterAll(() => {
  fs.rmSync(apps, { force: true, recursive: true });
});

const typecheckApp = (
  name: string,
  source: string,
  allowed: readonly string[] = []
) => {
  const app = path.join(apps, name);

  fs.mkdirSync(path.join(app, "node_modules"), { recursive: true });
  fs.symlinkSync(packageDirectory, path.join(app, "node_modules/sendwich"));
  fs.writeFileSync(path.join(app, "app.ts"), source);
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
    cwd: app,
    encoding: "utf-8",
  });

  const lines = stdout.split("\n").filter((line) => line.length > 0);

  const ownFile = (file: string) =>
    file.startsWith(path.join(packageDirectory, "dist")) ||
    file === path.join(app, "app.ts") ||
    path.basename(file).startsWith("lib.") ||
    allowed.includes(packageOf(file));

  return {
    errors: lines.filter((line) => !path.isAbsolute(line)),
    foreign: lines
      .filter((line) => path.isAbsolute(line) && !ownFile(line))
      .map((file) => path.relative(packageDirectory, file)),
    status,
  };
};

describe("published declarations", () => {
  it("typecheck in an app with skipLibCheck off, lib ES2022 and DOM, and no @types/node, and load no declarations outside sendwich", () => {
    expect(
      typecheckApp(
        "framework-free-entries",
        Object.keys(manifest.exports)
          .filter((entry) => !bindings.has(entry))
          .map(
            (entry, index) =>
              `export * as entry${index} from "sendwich/${entry.slice(2)}";\n`
          )
          .join("")
      )
    ).toStrictEqual({ errors: [], foreign: [], status: 0 });
  });

  it("typecheck the framework bindings in the same app, loading no declarations outside sendwich but their frameworks' types", () => {
    expect(
      typecheckApp(
        "bindings",
        [...bindings]
          .map(
            (entry) =>
              `export * as ${entry.slice(2)} from "sendwich/${entry.slice(2)}";\n`
          )
          .join(""),
        frameworkTypes
      )
    ).toStrictEqual({ errors: [], foreign: [], status: 0 });
  });

  it("report each misuse once, in words that name the mistake", () => {
    const misuses = [
      'import { s3Upload } from "sendwich/client";',
      'export const keyed = s3Upload({ endpoint: "/api", key: () => "k" });',
      'export const captioned = s3Upload<{ caption: string }>({ endpoint: "/api" });',
      'export const signed = s3Upload({ headers: { a: "b" }, sign: () => ({ url: "https://b.example.com" }) });',
    ];

    const { errors, status } = typecheckApp("misuses", misuses.join("\n"));

    const named = (phrase: string) =>
      errors.filter((line) => line.includes(phrase)).length;

    expect({
      endpoint: named(
        "endpoint goes without sign and key, and its one type argument is typeof your s3Handler route"
      ),
      headers: named(
        "headers go to an s3Handler route through endpoint. With sign, return each S3 request's headers from sign"
      ),
      lines: errors.flatMap(
        (line) => /^app\.ts\((?<row>\d+),/u.exec(line)?.groups?.row ?? []
      ),
      status,
    }).toStrictEqual({
      endpoint: 2,
      headers: 1,
      lines: ["2", "3", "4"],
      status: 1,
    });
  });
});
