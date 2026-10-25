// @effect-diagnostics nodeBuiltinImport:off -- This Oxlint plugin runs as Node tooling and resolves repository paths.
import path from "node:path";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree, Scope } from "@oxlint/plugins";

type ZoneName =
  | "client"
  | "dom"
  | "fastify"
  | "image"
  | "next"
  | "node"
  | "protocol"
  | "react"
  | "server"
  | "storage/fs"
  | "storage/memory"
  | "svelte"
  | "vue";

type GlobalsPolicy = "anywhere" | "inside-functions" | "never";

interface Zone {
  readonly name: ZoneName;
  readonly directory: string;
  readonly specifier: string;
  readonly imports: readonly ZoneName[];
  readonly typeImports: readonly ZoneName[];
  readonly browserGlobals: GlobalsPolicy;
  readonly frameworks: readonly string[];
}

const puppySource = "packages/puppy/src";

const zones: readonly Zone[] = [
  {
    browserGlobals: "never",
    directory: `${puppySource}/protocol`,
    frameworks: [],
    imports: [],
    name: "protocol",
    specifier: "#protocol",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/server`,
    frameworks: [],
    imports: ["protocol"],
    name: "server",
    specifier: "puppy/server",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/storage/fs`,
    frameworks: [],
    imports: ["server"],
    name: "storage/fs",
    specifier: "puppy/storage/fs",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/storage/memory`,
    frameworks: [],
    imports: ["server"],
    name: "storage/memory",
    specifier: "puppy/storage/memory",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/next`,
    frameworks: ["next"],
    imports: ["server"],
    name: "next",
    specifier: "puppy/next",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/node`,
    frameworks: [],
    imports: ["server"],
    name: "node",
    specifier: "puppy/node",
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${puppySource}/fastify`,
    frameworks: ["fastify"],
    imports: ["server"],
    name: "fastify",
    specifier: "puppy/fastify",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: `${puppySource}/client`,
    frameworks: [],
    imports: ["protocol"],
    name: "client",
    specifier: "puppy/client",
    typeImports: ["server"],
  },
  {
    browserGlobals: "anywhere",
    directory: `${puppySource}/dom`,
    frameworks: [],
    imports: ["client"],
    name: "dom",
    specifier: "puppy/dom",
    typeImports: [],
  },
  {
    browserGlobals: "anywhere",
    directory: `${puppySource}/image`,
    frameworks: [],
    imports: [],
    name: "image",
    specifier: "puppy/image",
    typeImports: ["client"],
  },
  {
    browserGlobals: "inside-functions",
    directory: "packages/react/src",
    frameworks: ["react", "react-dom"],
    imports: ["client", "dom"],
    name: "react",
    specifier: "@puppy/react",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: "packages/vue/src",
    frameworks: ["vue"],
    imports: ["client", "dom"],
    name: "vue",
    specifier: "@puppy/vue",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: "packages/svelte/src",
    frameworks: ["svelte"],
    imports: ["client", "dom"],
    name: "svelte",
    specifier: "@puppy/svelte",
    typeImports: [],
  },
];

const frameworkPackages = [
  "@sveltejs/kit",
  "astro",
  "express",
  "fastify",
  "h3",
  "hono",
  "next",
  "react",
  "react-dom",
  "svelte",
  "vue",
];

const browserGlobals = new Set([
  "DataTransfer",
  "FileReader",
  "HTMLCanvasElement",
  "HTMLElement",
  "HTMLInputElement",
  "Image",
  "OffscreenCanvas",
  "XMLHttpRequest",
  "createImageBitmap",
  "document",
  "localStorage",
  "location",
  "navigator",
  "requestAnimationFrame",
  "sessionStorage",
  "window",
]);

const repoRoot = path.resolve(import.meta.dirname, "..");

const workspacePath = (filename: string) => {
  const relative = path
    .relative(repoRoot, path.resolve(filename))
    .split(path.sep)
    .join("/");

  return /(?:^|\/)(?<workspace>packages\/.+)$/u.exec(relative)?.groups
    ?.workspace;
};

const isWithin = (filename: string, directory: string) =>
  filename.startsWith(`${directory}/`);

const zoneOfPath = (filename: string) =>
  zones.find((zone) => isWithin(filename, zone.directory));

const zoneOfFile = (filename: string) => {
  const workspace = workspacePath(filename);

  return workspace === undefined ? undefined : zoneOfPath(workspace);
};

const isPuppySpecifier = (specifier: string) =>
  specifier === "puppy" ||
  specifier.startsWith("puppy/") ||
  specifier.startsWith("@puppy/") ||
  specifier.startsWith("#");

const frameworkOf = (specifier: string) =>
  frameworkPackages.find(
    (name) => specifier === name || specifier.startsWith(`${name}/`)
  );

const stringSource = (source: ESTree.Expression) =>
  source.type === "Literal" && source.value !== null
    ? String(source.value)
    : undefined;

const listOf = (names: readonly ZoneName[]) =>
  names.length === 0
    ? "nothing else in puppy"
    : names
        .map((name) => zones.find((zone) => zone.name === name)?.specifier)
        .join(", ");

const zoneImports = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);
    const zone = filename === undefined ? undefined : zoneOfPath(filename);

    if (filename === undefined || zone === undefined) {
      return {};
    }

    const check = (
      node: ESTree.Node,
      source: ESTree.Expression,
      typeOnly: boolean
    ) => {
      const specifier = stringSource(source);

      if (specifier === undefined) {
        return;
      }

      if (specifier.startsWith(".")) {
        const target = zoneOfPath(
          path.posix.normalize(
            path.posix.join(path.posix.dirname(filename), specifier)
          )
        );

        if (target !== zone) {
          context.report({
            data: {
              entry: target?.specifier ?? "a module inside this entry",
              specifier,
            },
            messageId: "relativeEscape",
            node,
          });
        }

        return;
      }

      const framework = frameworkOf(specifier);

      if (framework !== undefined) {
        if (!zone.frameworks.includes(framework)) {
          context.report({
            data: { framework, zone: zone.specifier },
            messageId: "framework",
            node,
          });
        }

        return;
      }

      if (!isPuppySpecifier(specifier)) {
        return;
      }

      const target = zones.find(
        (candidate) => candidate.specifier === specifier
      );

      if (target === undefined) {
        context.report({
          data: { specifier },
          messageId: "unknownEntry",
          node,
        });

        return;
      }

      if (target === zone) {
        context.report({ data: { specifier }, messageId: "selfImport", node });

        return;
      }

      if (
        zone.imports.includes(target.name) ||
        (typeOnly && zone.typeImports.includes(target.name))
      ) {
        return;
      }

      context.report({
        data: {
          allowed: listOf(zone.imports),
          target: target.specifier,
          zone: zone.specifier,
        },
        messageId: zone.typeImports.includes(target.name)
          ? "typeOnly"
          : "forbidden",
        node,
      });
    };

    return {
      ExportAllDeclaration(node) {
        check(node, node.source, node.exportKind === "type");
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null) {
          check(
            node,
            node.source,
            node.exportKind === "type" ||
              (node.specifiers.length > 0 &&
                node.specifiers.every(
                  (specifier) => specifier.exportKind === "type"
                ))
          );
        }
      },
      ImportDeclaration(node) {
        check(
          node,
          node.source,
          node.importKind === "type" ||
            (node.specifiers.length > 0 &&
              node.specifiers.every(
                (specifier) =>
                  specifier.type === "ImportSpecifier" &&
                  specifier.importKind === "type"
              ))
        );
      },
      ImportExpression(node) {
        check(node, node.source, false);
      },
      TSImportType(node) {
        check(node, node.source, true);
      },
    };
  },
  meta: {
    docs: {
      description:
        "Keep each puppy entry importing only the entries the zone table in AGENTS.md allows.",
    },
    messages: {
      forbidden:
        "{{zone}} cannot import {{target}}. It may import {{allowed}}. Wire rules both ends share belong in #protocol; anything else stays in the entry that uses it.",
      framework:
        "{{zone}} is framework-free and cannot import {{framework}}. Framework code belongs in its adapter (puppy/next, puppy/fastify) or binding (@puppy/react, @puppy/vue, @puppy/svelte).",
      relativeEscape:
        "{{specifier}} reaches into another entry's files. Import {{entry}} instead, so only its public surface is used.",
      selfImport:
        "{{specifier}} is this entry's own public name. Use a relative import inside an entry.",
      typeOnly:
        "{{zone}} may import {{target}} only with `import type`. Its runtime must not ship to the browser.",
      unknownEntry:
        "{{specifier}} is not a puppy entry. Public entries are listed in the zone table in AGENTS.md; add an entry there and in this plugin before importing it.",
    },
    type: "problem",
  },
});

const passThroughTypeNodes = new Set([
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);

const isTypePosition = (node: ESTree.Node) => {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (
      current.type.startsWith("TS") &&
      !passThroughTypeNodes.has(current.type)
    ) {
      return true;
    }
  }

  return false;
};

const isInsideFunction = (node: ESTree.Node) => {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (
      current.type === "ArrowFunctionExpression" ||
      current.type === "FunctionDeclaration" ||
      current.type === "FunctionExpression"
    ) {
      return true;
    }
  }

  return false;
};

const isDeclaredLocally = (name: string, scope: Scope | null): boolean =>
  scope !== null &&
  ((scope.set.get(name)?.defs.length ?? 0) > 0 ||
    isDeclaredLocally(name, scope.upper));

const isNonReferenceName = (node: ESTree.Node) => {
  const { parent } = node;

  return (
    parent === null ||
    (parent.type === "MemberExpression" &&
      parent.property === node &&
      !parent.computed) ||
    (parent.type === "Property" &&
      parent.key === node &&
      !parent.computed &&
      !parent.shorthand) ||
    (parent.type === "UnaryExpression" && parent.operator === "typeof")
  );
};

const browserGlobalsRule = defineRule({
  create(context) {
    const zone = zoneOfFile(context.filename);

    if (zone === undefined || zone.browserGlobals === "anywhere") {
      return {};
    }

    const report = (node: ESTree.Node, name: string) => {
      if (zone.browserGlobals === "never") {
        context.report({
          data: { name, zone: zone.specifier },
          messageId: "server",
          node,
        });

        return;
      }

      if (!isInsideFunction(node)) {
        context.report({
          data: { name, zone: zone.specifier },
          messageId: "moduleScope",
          node,
        });
      }
    };

    return {
      Identifier(node) {
        if (
          browserGlobals.has(node.name) &&
          !isNonReferenceName(node) &&
          !isTypePosition(node) &&
          !isDeclaredLocally(node.name, context.sourceCode.getScope(node))
        ) {
          report(node, node.name);
        }
      },
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          node.object.name === "globalThis" &&
          !node.computed &&
          node.property.type === "Identifier" &&
          browserGlobals.has(node.property.name)
        ) {
          report(node.property, node.property.name);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Keep browser globals out of server entries, and out of module scope in SSR-imported entries.",
    },
    messages: {
      moduleScope:
        "{{zone}} must stay importable during SSR. Read {{name}} inside the function that needs it, not while the module loads.",
      server:
        "{{name}} exists only in browsers, and {{zone}} runs on the server. Browser code belongs in puppy/client, puppy/dom, puppy/image, or a framework binding.",
    },
    type: "problem",
  },
});

const knownZone = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    if (
      filename === undefined ||
      !isWithin(filename, puppySource) ||
      zoneOfPath(filename) !== undefined
    ) {
      return {};
    }

    return {
      Program(node) {
        context.report({
          data: {
            entries: zones
              .flatMap((zone) =>
                isWithin(zone.directory, puppySource)
                  ? [zone.directory.slice(puppySource.length + 1)]
                  : []
              )
              .join(", "),
          },
          messageId: "unzoned",
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        "Every file under packages/puppy/src belongs to exactly one entry directory.",
    },
    messages: {
      unzoned:
        "This file belongs to no puppy entry. Move it into one entry directory under packages/puppy/src ({{entries}}). Wire rules both ends share go in protocol; anything else goes beside the one entry that uses it.",
    },
    type: "problem",
  },
});

export default definePlugin({
  meta: { name: "puppy-boundaries" },
  rules: {
    "browser-globals": browserGlobalsRule,
    "known-zone": knownZone,
    "zone-imports": zoneImports,
  },
});
