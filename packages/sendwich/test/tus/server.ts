// @effect-diagnostics-next-line nodeBuiltinImport:off -- the fake tus server is Vitest setup that serves the browser tests over node:http
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the fake tus server is Vitest setup that serves the browser tests over node:http
import type { IncomingMessage, ServerResponse } from "node:http";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    tusEndpoint: string;
  }
}

interface Stored {
  readonly url: string;
  readonly length: number;
  readonly metadata: Readonly<Record<string, string>>;
  readonly authorization: string | null;
  readonly offsets: number[];
  body: Buffer;
  aborted: boolean;
}

interface Collection {
  posts: number;
  failedPatch: boolean;
  stalledPatch: boolean;
  parkedHead: (() => void) | null;
  readonly uploads: Map<string, Stored>;
}

const collections = new Map<string, Collection>();

let created = 0;

const collectionAt = (path: string) => {
  const known = collections.get(path) ?? {
    failedPatch: false,
    parkedHead: null,
    posts: 0,
    stalledPatch: false,
    uploads: new Map<string, Stored>(),
  };

  collections.set(path, known);

  return known;
};

const metadataOf = (header: string) =>
  Object.fromEntries(
    header
      .split(",")
      .filter((pair) => pair !== "")
      .map((pair) => {
        const [key = "", value = ""] = pair.trim().split(" ");

        return [key, Buffer.from(value, "base64").toString("utf-8")];
      })
  );

const recordOf = (stored: Stored) => ({
  aborted: stored.aborted,
  authorization: stored.authorization,
  length: stored.length,
  metadata: stored.metadata,
  offsets: stored.offsets,
  received: stored.body.toString("utf-8"),
  url: stored.url,
});

const stallsAt = (
  modes: ReadonlySet<string>,
  offset: number,
  collection: Collection
) => {
  const pausing = modes.has("pause") && offset > 0 && !collection.stalledPatch;

  collection.stalledPatch ||= pausing;

  return modes.has("stall") || pausing || (modes.has("hold") && offset > 0);
};

const steered = (
  collection: Collection,
  query: URLSearchParams,
  answer: (
    status: number,
    headers?: Readonly<Record<string, string>>,
    body?: string
  ) => void
) => {
  if (query.has("parked")) {
    answer(200, {}, String(collection.parkedHead !== null));

    return true;
  }

  if (query.has("release")) {
    collection.parkedHead?.();
    collection.parkedHead = null;
    answer(204);

    return true;
  }

  return false;
};

const bodyOf = (incoming: IncomingMessage, then: (body: Buffer) => void) => {
  const chunks: Buffer[] = [];

  incoming.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  incoming.on("end", () => {
    then(Buffer.concat(chunks));
  });
};

const serve = (incoming: IncomingMessage, outgoing: ServerResponse) => {
  const base = `http://${incoming.headers.host ?? "127.0.0.1"}`;
  const { pathname } = new URL(incoming.url ?? "/", base);
  const split = pathname.lastIndexOf("/") + 1;
  const collection = collectionAt(pathname.slice(0, split));
  const stored = collection.uploads.get(pathname.slice(split));
  const modes = new Set(pathname.split("/"));

  const answer = (
    status: number,
    headers: Readonly<Record<string, string>> = {},
    body = ""
  ) => {
    outgoing.writeHead(status, {
      "access-control-allow-headers":
        incoming.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, HEAD, OPTIONS, PATCH, POST",
      "access-control-allow-origin": "*",
      "access-control-expose-headers":
        "Location, Upload-Offset, Upload-Length, Tus-Resumable",
      "cache-control": "no-store",
      "tus-resumable": "1.0.0",
      ...headers,
    });
    outgoing.end(body);
  };

  switch (incoming.method ?? "GET") {
    case "OPTIONS": {
      answer(204);

      return;
    }

    case "POST": {
      collection.posts += 1;

      if (modes.has("forbidden")) {
        answer(
          403,
          { "content-type": "application/json" },
          JSON.stringify({ reason: "no uploads here" })
        );

        return;
      }

      created += 1;

      const id = `upload-${created}`;
      const url = `${base}${pathname}${id}`;

      collection.uploads.set(id, {
        aborted: false,
        authorization: incoming.headers.authorization ?? null,
        body: Buffer.alloc(0),
        length: Number(incoming.headers["upload-length"]),
        metadata: metadataOf(String(incoming.headers["upload-metadata"] ?? "")),
        offsets: [],
        url,
      });
      answer(201, { location: url });

      return;
    }

    case "HEAD": {
      if (stored === undefined) {
        answer(404);

        return;
      }

      const answerHead = () => {
        answer(200, {
          "upload-length": String(stored.length),
          "upload-offset": String(stored.body.length),
        });
      };

      if (modes.has("hold")) {
        collection.parkedHead = answerHead;
      } else {
        answerHead();
      }

      return;
    }

    case "PATCH": {
      if (stored === undefined) {
        answer(404);

        return;
      }

      const offset = Number(incoming.headers["upload-offset"]);

      stored.offsets.push(offset);

      if (stallsAt(modes, offset, collection)) {
        outgoing.on("close", () => {
          stored.aborted = !outgoing.writableEnded;
        });
        incoming.resume();

        return;
      }

      bodyOf(incoming, (body) => {
        if (modes.has("flaky") && !collection.failedPatch) {
          collection.failedPatch = true;
          stored.body = body.subarray(0, Math.floor(body.length / 2));
          answer(500);

          return;
        }

        stored.body = Buffer.concat([stored.body, body]);
        answer(204, { "upload-offset": String(stored.body.length) });
      });

      return;
    }

    default: {
      const { searchParams } = new URL(incoming.url ?? "/", base);

      if (steered(collection, searchParams, answer)) {
        return;
      }

      answer(
        200,
        { "content-type": "application/json" },
        JSON.stringify(
          stored === undefined
            ? {
                posts: collection.posts,
                uploads: [...collection.uploads.values()].map(recordOf),
              }
            : recordOf(stored)
        )
      );
    }
  }
};

export default function setup(project: TestProject) {
  const server = createServer(serve);

  return Effect.runPromise(
    Effect.callback<() => void>((resume) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();

        const port =
          address === null || Predicate.isString(address) ? 0 : address.port;

        project.provide("tusEndpoint", `http://127.0.0.1:${port}`);
        resume(
          Effect.succeed(() => {
            server.closeAllConnections();
            server.close();
          })
        );
      });
    })
  );
}
