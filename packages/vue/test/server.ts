// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test server observes the client closing its node:http request
import type { IncomingMessage, ServerResponse } from "node:http";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { toNodeHandler } from "puppy/node";
import { createPuppy, defineStorage } from "puppy/server";
import type { PutOptions } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

class StoragePlanted extends Data.TaggedError("StoragePlanted")<{
  readonly key: string;
}> {}

const testRouter = (events: string[]) => {
  const inner = memoryStorage();
  const failed = new Set<string>();

  const held = (key: string) =>
    Effect.sync(() => {
      events.push(`holding ${key}`);
    }).pipe(Effect.andThen(Effect.never));

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and put only hands Effect.runPromise's or the inner storage's Promise to the router
  const put = (
    key: string,
    body: ReadableStream<Uint8Array>,
    options: PutOptions
  ) => {
    if (key.startsWith(".puppy/")) {
      return inner.put(key, body, options);
    }

    if (key.includes("hold")) {
      return Effect.runPromise(held(key));
    }

    if (key.includes("flaky") && !failed.has("flaky")) {
      failed.add("flaky");

      return Effect.runPromise(Effect.fail(new StoragePlanted({ key })));
    }

    return inner.put(key, body, options);
  };

  const p = createPuppy()({
    secret: "the-vue-binding-test-secret-of-at-least-32-bytes",
    storage: defineStorage({ ...inner, put }),
  });

  return p.router({
    attachments: p
      .route({
        accept: {
          "application/pdf": { maxSize: "1MB" },
          "image/png": { maxSize: "1MB" },
        },
        fileMeta: Schema.toStandardSchemaV1(
          Schema.Struct({ caption: Schema.optional(Schema.String) })
        ),
        input: Schema.toStandardSchemaV1(
          Schema.Struct({ ticketId: Schema.String })
        ),
        maxFiles: 10,
      })
      .authorize(({ input }) => ({ ticketId: input.ticketId }))
      .key(({ file }) => `${file.id}-${file.name}`)
      .onUploaded(({ claims, file }) => {
        events.push(
          `uploaded ${file.name} ticket=${claims.ticketId} caption=${file.meta.caption ?? "none"}`
        );

        return { ticketId: claims.ticketId };
      }),
  });
};

export const testServer = () => {
  const events: string[] = [];
  const handle = toNodeHandler(testRouter(events), { context: () => ({}) });

  return {
    events,
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and handle only returns the node handler's Promise
    handle: (request: IncomingMessage, response: ServerResponse) => {
      response.once("close", () => {
        if (!response.writableFinished) {
          events.push(`closed ${request.method ?? "GET"} before the response`);
        }
      });

      return handle(request, response);
    },
  };
};
