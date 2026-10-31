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

const workspace = mkdtempSync(path.join(tmpdir(), "puppy-boundaries-"));

after(() => {
  rmSync(workspace, { force: true, recursive: true });
});

type Finding = readonly [rule: string, line: number];

const fixtures = new Map<string, string>([
  [
    "packages/puppy/src/client/global-this.ts",
    "export const page = globalThis.location;\n",
  ],
  [
    "packages/puppy/src/client/types-only.ts",
    "export type Target = HTMLElement;\n",
  ],
  [
    "packages/puppy/src/client/shadowed.ts",
    "const document = { title: 1 };\nexport const title = document.title;\n",
  ],
  [
    "packages/puppy/src/dom/image-import.ts",
    'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  ],
  [
    "packages/puppy/src/client/react-import.ts",
    'import { x } from "react";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/client/image-import.ts",
    'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  ],
  [
    "packages/puppy/src/client/self-import.ts",
    'import { x } from "puppy/client";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/client/unknown-entry.ts",
    'import { x } from "puppy/internal";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/client/module-scope.ts",
    "export const title = document.title;\n",
  ],
  [
    "packages/puppy/src/client/in-function.ts",
    "export const title = () => document.title;\n",
  ],
  [
    "packages/puppy/src/client/ssr-guard.ts",
    'export const browser = typeof window !== "undefined";\n',
  ],
  [
    "packages/puppy/src/client/same-entry.ts",
    'import { x } from "./module-scope.ts";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/image/type-import.ts",
    'import type { Uploader } from "puppy/client";\nexport type { Uploader };\n',
  ],
  [
    "packages/puppy/src/image/inline-type-import.ts",
    'import { type Uploader } from "puppy/client";\nexport type { Uploader };\n',
  ],
  [
    "packages/puppy/src/image/value-import.ts",
    'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  ],
  [
    "packages/puppy/src/image/value-reexport.ts",
    'export * from "puppy/client";\n',
  ],
  [
    "packages/puppy/src/image/type-reexport.ts",
    'export type * from "puppy/client";\n',
  ],
  [
    "packages/puppy/src/image/dynamic-import.ts",
    'export const load = () => import("puppy/client");\n',
  ],
  [
    "packages/puppy/src/dom/relative-escape.ts",
    'import { x } from "../client/internal.ts";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/dom/public-client.ts",
    'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  ],
  [
    "packages/puppy/src/dom/document.ts",
    "export const body = document.body;\n",
  ],
  ["packages/puppy/src/utils.ts", "export const x = 1;\n"],
  [
    "packages/puppy/src/client/protocol-import.ts",
    'import { x } from "#protocol";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/dom/protocol-import.ts",
    'import { x } from "#protocol";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/protocol/client-import.ts",
    'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  ],
  [
    "packages/puppy/src/server/protocol-import.ts",
    'import { x } from "#protocol";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/server/client-import.ts",
    'import { s3Upload } from "puppy/client";\nexport { s3Upload };\n',
  ],
  [
    "packages/puppy/src/server/window.ts",
    "export const href = () => window.location.href;\n",
  ],
  [
    "packages/puppy/src/client/server-import.ts",
    'import { s3Handler } from "puppy/server";\nexport { s3Handler };\n',
  ],
  [
    "packages/puppy/src/protocol/in-function.ts",
    "export const title = () => document.title;\n",
  ],
  [
    "packages/react/src/react-ok.ts",
    'import { useSyncExternalStore } from "react";\nimport { httpUpload } from "puppy/client";\nexport { httpUpload, useSyncExternalStore };\n',
  ],
  [
    "packages/react/src/image-import.ts",
    'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  ],
  [
    "packages/react/src/vue-import.ts",
    'import { ref } from "vue";\nexport { ref };\n',
  ],
  [
    "packages/puppy/test/anything.test.ts",
    'import { x } from "puppy/image";\nimport { y } from "../src/client/module-scope.ts";\nexport { x, y };\n',
  ],
]);

const expected = new Map<string, readonly Finding[]>([
  ["packages/puppy/src/client/global-this.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/client/types-only.ts", []],
  ["packages/puppy/src/client/shadowed.ts", []],
  ["packages/puppy/src/dom/image-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/react-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/image-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/self-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/unknown-entry.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/module-scope.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/client/in-function.ts", []],
  ["packages/puppy/src/client/ssr-guard.ts", []],
  ["packages/puppy/src/client/same-entry.ts", []],
  ["packages/puppy/src/image/type-import.ts", []],
  ["packages/puppy/src/image/inline-type-import.ts", []],
  ["packages/puppy/src/image/value-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/image/value-reexport.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/image/type-reexport.ts", []],
  ["packages/puppy/src/image/dynamic-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/dom/relative-escape.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/dom/public-client.ts", []],
  ["packages/puppy/src/dom/document.ts", []],
  ["packages/puppy/src/utils.ts", [["known-zone", 1]]],
  ["packages/puppy/src/client/protocol-import.ts", []],
  ["packages/puppy/src/dom/protocol-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/protocol/client-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/protocol/in-function.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/server/protocol-import.ts", []],
  ["packages/puppy/src/server/client-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/server/window.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/client/server-import.ts", [["zone-imports", 1]]],
  ["packages/react/src/react-ok.ts", []],
  ["packages/react/src/image-import.ts", [["zone-imports", 1]]],
  ["packages/react/src/vue-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/test/anything.test.ts", []],
]);

const findingLine =
  /^(?<file>.+):(?<line>\d+):\d+: .* \[Error\/puppy-boundaries\((?<rule>[a-z-]+)\)\]$/u;

const lintFixtures = () => {
  for (const [file, source] of fixtures) {
    const absolute = path.join(workspace, file);

    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, source);
  }

  const config = path.join(workspace, "oxlint.json");

  writeFileSync(
    config,
    JSON.stringify({
      jsPlugins: [{ name: "puppy-boundaries", specifier: plugin }],
      rules: {
        "puppy-boundaries/browser-globals": "error",
        "puppy-boundaries/known-zone": "error",
        "puppy-boundaries/zone-imports": "error",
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
    [...fixtures.keys()].map((file) => [file, []])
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
  assert.deepEqual(lintFixtures(), expected);
});
