// @effect-diagnostics nodeBuiltinImport:off -- This test writes fixture files and runs the real oxlint binary against them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");

const oxlint = path.join(repoRoot, "node_modules/.bin/oxlint");

const plugin = path.join(repoRoot, "scripts/oxlint-plugin-boundaries.ts");

const workspace = mkdtempSync(path.join(tmpdir(), "sendwich-boundaries-"));

after(() => {
  rmSync(workspace, { force: true, recursive: true });
});

type Finding = readonly [rule: string, line: number];

interface Fixture {
  readonly file: string;
  readonly findings: readonly Finding[];
  readonly source: string;
}

const fixtures: readonly Fixture[] = [
  {
    file: "packages/sendwich/src/client/global-this.ts",
    findings: [["browser-globals", 1]],
    source: "export const page = globalThis.location;\n",
  },
  {
    file: "packages/sendwich/src/client/types-only.ts",
    findings: [],
    source: "export type Target = HTMLElement;\n",
  },
  {
    file: "packages/sendwich/src/client/shadowed.ts",
    findings: [],
    source:
      "const document = { title: 1 };\nexport const title = document.title;\n",
  },
  {
    file: "packages/sendwich/src/dom/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "sendwich/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/sendwich/src/client/react-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "react";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/client/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "sendwich/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/sendwich/src/client/self-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "sendwich/client";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/client/unknown-entry.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "sendwich/internal";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/client/module-scope.ts",
    findings: [["browser-globals", 1]],
    source: "export const title = document.title;\n",
  },
  {
    file: "packages/sendwich/src/client/in-function.ts",
    findings: [],
    source: "export const title = () => document.title;\n",
  },
  {
    file: "packages/sendwich/src/client/ssr-guard.ts",
    findings: [],
    source: 'export const browser = typeof window !== "undefined";\n',
  },
  {
    file: "packages/sendwich/src/client/same-entry.ts",
    findings: [],
    source: 'import { x } from "./module-scope.ts";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/image/type-import.ts",
    findings: [],
    source:
      'import type { Uploader } from "sendwich/client";\nexport type { Uploader };\n',
  },
  {
    file: "packages/sendwich/src/image/inline-type-import.ts",
    findings: [],
    source:
      'import { type Uploader } from "sendwich/client";\nexport type { Uploader };\n',
  },
  {
    file: "packages/sendwich/src/image/value-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { httpUpload } from "sendwich/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/sendwich/src/image/value-reexport.ts",
    findings: [["zone-imports", 1]],
    source: 'export * from "sendwich/client";\n',
  },
  {
    file: "packages/sendwich/src/image/type-reexport.ts",
    findings: [],
    source: 'export type * from "sendwich/client";\n',
  },
  {
    file: "packages/sendwich/src/image/dynamic-import.ts",
    findings: [["zone-imports", 1]],
    source: 'export const load = () => import("sendwich/client");\n',
  },
  {
    file: "packages/sendwich/src/dom/relative-escape.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "../client/internal.ts";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/dom/public-client.ts",
    findings: [],
    source:
      'import { httpUpload } from "sendwich/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/sendwich/src/dom/document.ts",
    findings: [],
    source: "export const body = document.body;\n",
  },
  {
    file: "packages/sendwich/src/utils.ts",
    findings: [["known-zone", 1]],
    source: "export const x = 1;\n",
  },
  {
    file: "packages/sendwich/src/client/protocol-import.ts",
    findings: [],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/dom/protocol-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/client/protocol-types-import.ts",
    findings: [],
    source:
      'import type { Size } from "#protocol/types";\nexport type { Size };\n',
  },
  {
    file: "packages/sendwich/src/dom/protocol-types-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type { Size } from "#protocol/types";\nexport type { Size };\n',
  },
  {
    file: "packages/sendwich/src/server/protocol-unknown-subpath.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type { Size } from "#protocol/internal";\nexport type { Size };\n',
  },
  {
    file: "packages/sendwich/src/protocol/client-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { httpUpload } from "sendwich/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/sendwich/src/server/protocol-import.ts",
    findings: [],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/sendwich/src/server/client-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { s3Upload } from "sendwich/client";\nexport { s3Upload };\n',
  },
  {
    file: "packages/sendwich/src/server/window.ts",
    findings: [["browser-globals", 1]],
    source: "export const href = () => window.location.href;\n",
  },
  {
    file: "packages/sendwich/src/client/server-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { s3Handler } from "sendwich/server";\nexport { s3Handler };\n',
  },
  {
    file: "packages/sendwich/src/protocol/in-function.ts",
    findings: [["browser-globals", 1]],
    source: "export const title = () => document.title;\n",
  },
  {
    file: "packages/sendwich/src/react/react-ok.ts",
    findings: [],
    source:
      'import { useSyncExternalStore } from "react";\nimport { httpUpload } from "sendwich/client";\nexport { httpUpload, useSyncExternalStore };\n',
  },
  {
    file: "packages/sendwich/src/react/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "sendwich/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/sendwich/src/react/vue-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { ref } from "vue";\nexport { ref };\n',
  },
  {
    file: "packages/sendwich/src/client/schema-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import * as Schema from "effect/Schema";\nexport const json = Schema.Json;\n',
  },
  {
    file: "packages/sendwich/src/client/schema-type-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type * as Schema from "effect/Schema";\nexport type Json = Schema.Json;\n',
  },
  {
    file: "packages/sendwich/src/client/schema-barrel-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { Schema } from "effect";\nexport const json = Schema.Json;\n',
  },
  {
    file: "packages/sendwich/src/client/schema-barrel-namespace.ts",
    findings: [["zone-imports", 1]],
    source:
      'import * as EffectLib from "effect";\nexport const json = EffectLib.Schema.Json;\n',
  },
  {
    file: "packages/sendwich/src/vue/schema-barrel-reexport.ts",
    findings: [["zone-imports", 1]],
    source: 'export * from "effect";\n',
  },
  {
    file: "packages/sendwich/src/client/schema-inline-type.ts",
    findings: [["zone-imports", 1]],
    source: 'export type Json = import("effect/Schema").Json;\n',
  },
  {
    file: "packages/sendwich/src/protocol/schema-issue-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import * as SchemaIssue from "effect/SchemaIssue";\nexport { SchemaIssue };\n',
  },
  {
    file: "packages/sendwich/src/dom/schema-reexport.ts",
    findings: [["zone-imports", 1]],
    source: 'export * from "effect/SchemaTransformation";\n',
  },
  {
    file: "packages/sendwich/src/react/schema-named-reexport.ts",
    findings: [["zone-imports", 1]],
    source: 'export { Schema } from "effect";\n',
  },
  {
    file: "packages/sendwich/src/client/effect-import.ts",
    findings: [],
    source:
      'import * as Result from "effect/Result";\nimport { Option } from "effect";\nexport { Option, Result };\n',
  },
  {
    file: "packages/sendwich/src/server/schema-import.ts",
    findings: [],
    source:
      'import * as Schema from "effect/Schema";\nexport const json = Schema.Json;\n',
  },
  {
    file: "packages/sendwich/test/anything.test.ts",
    findings: [],
    source:
      'import { x } from "sendwich/image";\nimport { y } from "../src/client/module-scope.ts";\nexport { x, y };\n',
  },
];

const findingLine =
  /^(?<file>.+):(?<line>\d+):\d+: .* \[Error\/sendwich-boundaries\((?<rule>[a-z-]+)\)\]$/u;

const lintFixtures = () => {
  for (const { file, source } of fixtures) {
    const absolute = path.join(workspace, file);

    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, source);
  }

  const config = path.join(workspace, "oxlint.json");

  writeFileSync(
    config,
    JSON.stringify({
      jsPlugins: [{ name: "sendwich-boundaries", specifier: plugin }],
      rules: {
        "sendwich-boundaries/browser-globals": "error",
        "sendwich-boundaries/known-zone": "error",
        "sendwich-boundaries/zone-imports": "error",
      },
    })
  );

  const result = spawnSync(
    oxlint,
    [
      "-c",
      config,
      "--no-ignore",
      "--format=unix",
      path.join(workspace, "packages"),
    ],
    { encoding: "utf-8" }
  );

  const findings = new Map<string, Finding[]>(
    fixtures.map(({ file }) => [file, []])
  );

  for (const line of result.stdout.split("\n")) {
    const groups = findingLine.exec(line)?.groups;

    if (groups?.file === undefined || groups.rule === undefined) {
      continue;
    }

    const file = path
      .relative(workspace, groups.file)
      .split(path.sep)
      .join("/");

    findings.get(file)?.push([groups.rule, Number(groups.line)]);
  }

  return findings;
};

await test("boundary rules report exactly the planted violations", () => {
  assert.deepEqual(
    lintFixtures(),
    new Map(fixtures.map(({ file, findings }) => [file, findings]))
  );
});
