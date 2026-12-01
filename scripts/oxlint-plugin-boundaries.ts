// @effect-diagnostics nodeBuiltinImport:off -- This Oxlint plugin runs as Node tooling and resolves repository paths.
import path from "node:path";

import { definePlugin, defineRule } from "@oxlint/plugins";
import type { ESTree, Scope } from "@oxlint/plugins";

type ZoneName =
  | "client"
  | "dom"
  | "image"
  | "protocol"
  | "react"
  | "server"
  | "svelte"
  | "vue";

type GlobalsPolicy = "anywhere" | "inside-functions" | "never";

interface Zone {
  readonly name: ZoneName;
  readonly directory: string;
  readonly specifier: string;
  readonly subpaths?: readonly string[];
  readonly imports: readonly ZoneName[];
  readonly typeImports: readonly ZoneName[];
  readonly browserGlobals: GlobalsPolicy;
  readonly frameworks: readonly string[];
  readonly schema: boolean;
}

const sendwichSource = "packages/sendwich/src";

const zones: readonly Zone[] = [
  {
    browserGlobals: "never",
    directory: `${sendwichSource}/protocol`,
    frameworks: [],
    imports: [],
    name: "protocol",
    schema: false,
    specifier: "#protocol",
    subpaths: ["#protocol/types"],
    typeImports: [],
  },
  {
    browserGlobals: "never",
    directory: `${sendwichSource}/server`,
    frameworks: [],
    imports: ["protocol"],
    name: "server",
    schema: true,
    specifier: "sendwich/server",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: `${sendwichSource}/client`,
    frameworks: [],
    imports: ["protocol"],
    name: "client",
    schema: false,
    specifier: "sendwich/client",
    typeImports: [],
  },
  {
    browserGlobals: "anywhere",
    directory: `${sendwichSource}/dom`,
    frameworks: [],
    imports: ["client"],
    name: "dom",
    schema: false,
    specifier: "sendwich/dom",
    typeImports: [],
  },
  {
    browserGlobals: "anywhere",
    directory: `${sendwichSource}/image`,
    frameworks: [],
    imports: [],
    name: "image",
    schema: false,
    specifier: "sendwich/image",
    typeImports: ["client"],
  },
  {
    browserGlobals: "inside-functions",
    directory: `${sendwichSource}/react`,
    frameworks: ["react", "react-dom"],
    imports: ["client", "dom"],
    name: "react",
    schema: false,
    specifier: "sendwich/react",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: `${sendwichSource}/vue`,
    frameworks: ["vue"],
    imports: ["client", "dom"],
    name: "vue",
    schema: false,
    specifier: "sendwich/vue",
    typeImports: [],
  },
  {
    browserGlobals: "inside-functions",
    directory: `${sendwichSource}/svelte`,
    frameworks: ["svelte"],
    imports: ["client", "dom"],
    name: "svelte",
    schema: false,
    specifier: "sendwich/svelte",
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

const isSendwichSpecifier = (specifier: string) =>
  specifier === "sendwich" ||
  specifier.startsWith("sendwich/") ||
  specifier.startsWith("#");

const frameworkOf = (specifier: string) =>
  frameworkPackages.find(
    (name) => specifier === name || specifier.startsWith(`${name}/`)
  );

const isSchemaName = (name: string) => name.startsWith("Schema");

const isSchemaModule = (specifier: string) =>
  specifier.startsWith("effect/") &&
  isSchemaName(specifier.slice("effect/".length));

const exportedName = (name: ESTree.ModuleExportName) =>
  name.type === "Identifier" ? name.name : name.value;

const namesSchema = (
  specifiers: readonly (
    | ESTree.ImportDeclarationSpecifier
    | ESTree.ExportSpecifier
  )[]
) =>
  specifiers.some((specifier) => {
    if (specifier.type === "ExportSpecifier") {
      return isSchemaName(exportedName(specifier.local));
    }

    return (
      specifier.type !== "ImportSpecifier" ||
      isSchemaName(exportedName(specifier.imported))
    );
  });

const stringSource = (source: ESTree.Expression) =>
  source.type === "Literal" && source.value !== null
    ? String(source.value)
    : undefined;

const listOf = (names: readonly ZoneName[]) =>
  names.length === 0
    ? "nothing else in sendwich"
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
      typeOnly: boolean,
      named = false
    ) => {
      const specifier = stringSource(source);

      if (specifier === undefined) {
        return;
      }

      if (
        !zone.schema &&
        (isSchemaModule(specifier) || (named && specifier === "effect"))
      ) {
        context.report({
          data: { zone: zone.specifier },
          messageId: "schema",
          node,
        });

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

      if (!isSendwichSpecifier(specifier)) {
        return;
      }

      const target = zones.find(
        (candidate) =>
          candidate.specifier === specifier ||
          candidate.subpaths?.includes(specifier) === true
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
        check(node, node.source, node.exportKind === "type", true);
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
                )),
            namesSchema(node.specifiers)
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
              )),
          namesSchema(node.specifiers)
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
        "Keep each sendwich entry importing only the entries the zone table in AGENTS.md allows.",
    },
    messages: {
      forbidden:
        "{{zone}} cannot import {{target}}. It may import {{allowed}}. Code both the client and the server need belongs in #protocol; anything else stays in the entry that uses it.",
      framework:
        "{{zone}} is framework-free and cannot import {{framework}}. Framework code belongs in its binding (sendwich/react, sendwich/vue, sendwich/svelte).",
      relativeEscape:
        "{{specifier}} reaches into another entry's files. Import {{entry}} instead, so only its public surface is used.",
      schema:
        "{{zone}} ships to the browser, so it cannot import Effect Schema, not even its types. Check the value with a plain function that returns a Result or an Option, using effect/Predicate type guards. Schema belongs only in sendwich/server.",
      selfImport:
        "{{specifier}} is this entry's own public name. Use a relative import inside an entry.",
      typeOnly:
        "{{zone}} may import {{target}} only with `import type`. Its runtime must not ship to the browser.",
      unknownEntry:
        "{{specifier}} is not a sendwich entry. Public entries are listed in the zone table in AGENTS.md; add an entry there and in this plugin before importing it.",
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
          messageId: "browserOnly",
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
        "Keep browser globals out of server code, and out of module scope in SSR-imported entries.",
    },
    messages: {
      browserOnly:
        "{{name}} exists only in browsers, and {{zone}} also runs on the server. Browser code belongs in sendwich/client, sendwich/dom, sendwich/image, or a framework binding.",
      moduleScope:
        "{{zone}} must stay importable during SSR. Read {{name}} inside the function that needs it, not while the module loads.",
    },
    type: "problem",
  },
});

const knownZone = defineRule({
  create(context) {
    const filename = workspacePath(context.filename);

    if (
      filename === undefined ||
      !isWithin(filename, sendwichSource) ||
      zoneOfPath(filename) !== undefined
    ) {
      return {};
    }

    return {
      Program(node) {
        context.report({
          data: {
            entries: zones
              .map((zone) => zone.directory.slice(sendwichSource.length + 1))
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
        "Every file under packages/sendwich/src belongs to exactly one entry directory.",
    },
    messages: {
      unzoned:
        "This file belongs to no sendwich entry. Move it into one entry directory under packages/sendwich/src ({{entries}}), beside the one entry that uses it.",
    },
    type: "problem",
  },
});

export default definePlugin({
  meta: { name: "sendwich-boundaries" },
  rules: {
    "browser-globals": browserGlobalsRule,
    "known-zone": knownZone,
    "zone-imports": zoneImports,
  },
});
