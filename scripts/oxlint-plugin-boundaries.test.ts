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

interface Fixture {
  readonly file: string;
  readonly findings: readonly Finding[];
  readonly source: string;
}

const fixtures: readonly Fixture[] = [
  {
    file: "packages/puppy/src/client/global-this.ts",
    findings: [["browser-globals", 1]],
    source: "export const page = globalThis.location;\n",
  },
  {
    file: "packages/puppy/src/client/types-only.ts",
    findings: [],
    source: "export type Target = HTMLElement;\n",
  },
  {
    file: "packages/puppy/src/client/shadowed.ts",
    findings: [],
    source:
      "const document = { title: 1 };\nexport const title = document.title;\n",
  },
  {
    file: "packages/puppy/src/dom/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/puppy/src/client/react-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "react";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/client/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/puppy/src/client/self-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "puppy/client";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/client/unknown-entry.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "puppy/internal";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/client/module-scope.ts",
    findings: [["browser-globals", 1]],
    source: "export const title = document.title;\n",
  },
  {
    file: "packages/puppy/src/client/in-function.ts",
    findings: [],
    source: "export const title = () => document.title;\n",
  },
  {
    file: "packages/puppy/src/client/ssr-guard.ts",
    findings: [],
    source: 'export const browser = typeof window !== "undefined";\n',
  },
  {
    file: "packages/puppy/src/client/same-entry.ts",
    findings: [],
    source: 'import { x } from "./module-scope.ts";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/image/type-import.ts",
    findings: [],
    source:
      'import type { Uploader } from "puppy/client";\nexport type { Uploader };\n',
  },
  {
    file: "packages/puppy/src/image/inline-type-import.ts",
    findings: [],
    source:
      'import { type Uploader } from "puppy/client";\nexport type { Uploader };\n',
  },
  {
    file: "packages/puppy/src/image/value-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/puppy/src/image/value-reexport.ts",
    findings: [["zone-imports", 1]],
    source: 'export * from "puppy/client";\n',
  },
  {
    file: "packages/puppy/src/image/type-reexport.ts",
    findings: [],
    source: 'export type * from "puppy/client";\n',
  },
  {
    file: "packages/puppy/src/image/dynamic-import.ts",
    findings: [["zone-imports", 1]],
    source: 'export const load = () => import("puppy/client");\n',
  },
  {
    file: "packages/puppy/src/dom/relative-escape.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "../client/internal.ts";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/dom/public-client.ts",
    findings: [],
    source:
      'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/puppy/src/dom/document.ts",
    findings: [],
    source: "export const body = document.body;\n",
  },
  {
    file: "packages/puppy/src/utils.ts",
    findings: [["known-zone", 1]],
    source: "export const x = 1;\n",
  },
  {
    file: "packages/puppy/src/client/protocol-import.ts",
    findings: [],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/dom/protocol-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/client/protocol-types-import.ts",
    findings: [],
    source:
      'import type { Size } from "#protocol/types";\nexport type { Size };\n',
  },
  {
    file: "packages/puppy/src/dom/protocol-types-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type { Size } from "#protocol/types";\nexport type { Size };\n',
  },
  {
    file: "packages/puppy/src/protocol/types-self-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type { Size } from "#protocol/types";\nexport type { Size };\n',
  },
  {
    file: "packages/puppy/src/server/protocol-unknown-subpath.ts",
    findings: [["zone-imports", 1]],
    source:
      'import type { Size } from "#protocol/internal";\nexport type { Size };\n',
  },
  {
    file: "packages/puppy/src/protocol/client-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { httpUpload } from "puppy/client";\nexport { httpUpload };\n',
  },
  {
    file: "packages/puppy/src/server/protocol-import.ts",
    findings: [],
    source: 'import { x } from "#protocol";\nexport { x };\n',
  },
  {
    file: "packages/puppy/src/server/client-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { s3Upload } from "puppy/client";\nexport { s3Upload };\n',
  },
  {
    file: "packages/puppy/src/server/window.ts",
    findings: [["browser-globals", 1]],
    source: "export const href = () => window.location.href;\n",
  },
  {
    file: "packages/puppy/src/client/server-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { s3Handler } from "puppy/server";\nexport { s3Handler };\n',
  },
  {
    file: "packages/puppy/src/protocol/in-function.ts",
    findings: [["browser-globals", 1]],
    source: "export const title = () => document.title;\n",
  },
  {
    file: "packages/react/src/react-ok.ts",
    findings: [],
    source:
      'import { useSyncExternalStore } from "react";\nimport { httpUpload } from "puppy/client";\nexport { httpUpload, useSyncExternalStore };\n',
  },
  {
    file: "packages/react/src/image-import.ts",
    findings: [["zone-imports", 1]],
    source:
      'import { resizeImage } from "puppy/image";\nexport { resizeImage };\n',
  },
  {
    file: "packages/react/src/vue-import.ts",
    findings: [["zone-imports", 1]],
    source: 'import { ref } from "vue";\nexport { ref };\n',
  },
  {
    file: "packages/puppy/test/anything.test.ts",
    findings: [],
    source:
      'import { x } from "puppy/image";\nimport { y } from "../src/client/module-scope.ts";\nexport { x, y };\n',
  },
];

const findingLine =
  /^(?<file>.+):(?<line>\d+):\d+: .* \[Error\/puppy-boundaries\((?<rule>[a-z-]+)\)\]$/u;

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
