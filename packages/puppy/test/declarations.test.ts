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

const apps = fs.mkdtempSync(path.join(tmpdir(), "puppy-declarations-"));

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
  fs.rmSync(apps, { force: true, recursive: true });
});

const typecheckApp = (name: string, source: string) => {
  const app = path.join(apps, name);

  fs.mkdirSync(path.join(app, "node_modules"), { recursive: true });
  fs.symlinkSync(packageDirectory, path.join(app, "node_modules/puppy"));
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
    expect(
      typecheckApp(
        "every-entry",
        Object.keys(manifest.exports)
          .map(
            (entry, index) =>
              `export * as entry${index} from "puppy/${entry.slice(2)}";\n`
          )
          .join("")
      )
    ).toStrictEqual({ errors: [], foreign: [], status: 0 });
  });

  it("report each misuse once, in words that name the mistake", () => {
    const misuses = [
      'import { httpUpload, s3Upload } from "puppy/client";',
      'import { s3Handler } from "puppy/server";',
      "declare const secret: string | undefined;",
      "export const route = s3Handler({",
      '  authorize: () => ({ key: () => "k", owner: "u" }),',
      '  bucket: { credentials: { accessKeyId: "a", secretAccessKey: "b" }, endpoint: "https://b.example.com", region: "us-east-1" },',
      '  name: "avatars",',
      "  onUploaded: ({ object }) => ({ key: object.key }),",
      "  secret,",
      "});",
      'export const keyed = s3Upload({ endpoint: "/api", key: () => "k" });',
      'export const captioned = s3Upload<{ caption: string }>({ endpoint: "/api" });',
      'export const signed = s3Upload({ headers: { a: "b" }, sign: () => ({ url: "https://b.example.com" }) });',
      'export const spaced = httpUpload({ maxSize: "8 MB", url: "/api" });',
    ];

    expect(typecheckApp("misuses", misuses.join("\n"))).toStrictEqual({
      errors: [
        "app.ts(9,3): error TS2769: No overload matches this call.",
        "  The last overload gave the following error.",
        "    Type 'string | undefined' is not assignable to type 'string'.",
        "      Type 'undefined' is not assignable to type 'string'.",
        "app.ts(11,33): error TS2769: No overload matches this call.",
        "  The last overload gave the following error.",
        `    Type '"/api"' is not assignable to type '"endpoint goes without sign and key, and its one type argument is typeof your s3Handler route"'.`,
        `app.ts(12,58): error TS2322: Type '"/api"' is not assignable to type '"endpoint goes without sign and key, and its one type argument is typeof your s3Handler route"'.`,
        "app.ts(13,34): error TS2769: No overload matches this call.",
        "  The last overload gave the following error.",
        `    Type '{ a: string; }' is not assignable to type '"headers go to an s3Handler route through endpoint. With sign, return each S3 request's headers from sign"'.`,
        `app.ts(14,36): error TS2322: Type '"8 MB"' is not assignable to type 'Size | undefined'.`,
      ],
      foreign: [],
      status: 1,
    });
  });
});
