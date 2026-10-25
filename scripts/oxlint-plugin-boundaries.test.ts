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
    "packages/puppy/src/server/protocol-ok.ts",
    'import { x } from "#protocol";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/server/client-import.ts",
    'import { x } from "puppy/client";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/server/react-import.ts",
    'import { x } from "react";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/server/window.ts",
    "export const href = window.location.href;\n",
  ],
  [
    "packages/puppy/src/server/global-this.ts",
    "export const read = () => globalThis.document;\n",
  ],
  [
    "packages/puppy/src/server/types-only.ts",
    "export type Target = HTMLElement;\n",
  ],
  [
    "packages/puppy/src/server/shadowed.ts",
    "const document = { title: 1 };\nexport const title = document.title;\n",
  ],
  [
    "packages/puppy/src/client/type-import.ts",
    'import type { Router } from "puppy/server";\nexport type { Router };\n',
  ],
  [
    "packages/puppy/src/client/inline-type-import.ts",
    'import { type Router } from "puppy/server";\nexport type { Router };\n',
  ],
  [
    "packages/puppy/src/client/value-import.ts",
    'import { createPuppy } from "puppy/server";\nexport { createPuppy };\n',
  ],
  [
    "packages/puppy/src/client/value-reexport.ts",
    'export * from "puppy/server";\n',
  ],
  [
    "packages/puppy/src/client/type-reexport.ts",
    'export type * from "puppy/server";\n',
  ],
  [
    "packages/puppy/src/client/dynamic-import.ts",
    'export const load = () => import("puppy/server");\n',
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
    "packages/puppy/src/storage/fs/relative-escape.ts",
    'import { x } from "../../server/internal.ts";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/storage/fs/public-server.ts",
    'import { defineStorage } from "puppy/server";\nexport { defineStorage };\n',
  ],
  [
    "packages/puppy/src/storage/fs/protocol.ts",
    'import { x } from "#protocol";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/next/next-import.ts",
    'import { x } from "next/server";\nexport { x };\n',
  ],
  [
    "packages/puppy/src/dom/document.ts",
    "export const body = document.body;\n",
  ],
  ["packages/puppy/src/utils.ts", "export const x = 1;\n"],
  [
    "packages/react/src/react-ok.ts",
    'import { useSyncExternalStore } from "react";\nimport { createClient } from "puppy/client";\nexport { createClient, useSyncExternalStore };\n',
  ],
  [
    "packages/react/src/server-import.ts",
    'import { createPuppy } from "puppy/server";\nexport { createPuppy };\n',
  ],
  [
    "packages/react/src/vue-import.ts",
    'import { ref } from "vue";\nexport { ref };\n',
  ],
  [
    "packages/puppy/test/anything.test.ts",
    'import { x } from "puppy/server";\nimport { y } from "../src/client/module-scope.ts";\nexport { x, y };\n',
  ],
]);

const expected = new Map<string, readonly Finding[]>([
  ["packages/puppy/src/server/protocol-ok.ts", []],
  ["packages/puppy/src/server/client-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/server/react-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/server/window.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/server/global-this.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/server/types-only.ts", []],
  ["packages/puppy/src/server/shadowed.ts", []],
  ["packages/puppy/src/client/type-import.ts", []],
  ["packages/puppy/src/client/inline-type-import.ts", []],
  ["packages/puppy/src/client/value-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/value-reexport.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/type-reexport.ts", []],
  ["packages/puppy/src/client/dynamic-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/image-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/self-import.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/unknown-entry.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/client/module-scope.ts", [["browser-globals", 1]]],
  ["packages/puppy/src/client/in-function.ts", []],
  ["packages/puppy/src/client/ssr-guard.ts", []],
  ["packages/puppy/src/client/same-entry.ts", []],
  ["packages/puppy/src/storage/fs/relative-escape.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/storage/fs/public-server.ts", []],
  ["packages/puppy/src/storage/fs/protocol.ts", [["zone-imports", 1]]],
  ["packages/puppy/src/next/next-import.ts", []],
  ["packages/puppy/src/dom/document.ts", []],
  ["packages/puppy/src/utils.ts", [["known-zone", 1]]],
  ["packages/react/src/react-ok.ts", []],
  ["packages/react/src/server-import.ts", [["zone-imports", 1]]],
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
