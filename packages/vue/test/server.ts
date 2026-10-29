// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test receiver observes the client closing its node:http request
import type { IncomingMessage, ServerResponse } from "node:http";

import * as Effect from "effect/Effect";

const bodyOf = (request: IncomingMessage) =>
  Effect.callback<Uint8Array>((resume) => {
    const chunks: Uint8Array[] = [];

    request.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      resume(Effect.succeed(Buffer.concat(chunks)));
    });
  });

const formOf = (request: IncomingMessage) =>
  bodyOf(request).pipe(
    Effect.flatMap((body) =>
      Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
        () =>
          new Response(new Uint8Array(body), {
            headers: { "content-type": request.headers["content-type"] ?? "" },
            // oxlint-disable-next-line typescript/no-deprecated -- the receiver reads multipart the way a small backend would, with the platform's own parser
          }).formData()
      )
    )
  );

const textOf = (form: FormData, name: string) => {
  const value = form.get(name);

  return value instanceof File || value === null || value === ""
    ? "none"
    : value;
};

const answer = (
  response: ServerResponse,
  status: number,
  body: Readonly<Record<string, string>>
) => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
};

export const testServer = () => {
  const events: string[] = [];
  const failed = new Set<string>();

  return {
    events,
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and handle only returns Effect.runPromise's Promise to the middleware
    handle: (request: IncomingMessage, response: ServerResponse) => {
      response.once("close", () => {
        if (!response.writableFinished) {
          events.push(`closed ${request.method ?? "GET"} before the response`);
        }
      });

      return Effect.runPromise(
        formOf(request).pipe(
          Effect.flatMap((form) => {
            const file = form.get("file");
            const name = file instanceof File ? file.name : "";
            const ticket = textOf(form, "ticketId");

            if (name.includes("hold")) {
              events.push(`holding ${name}`);

              return Effect.never;
            }

            if (name.includes("flaky") && !failed.has(name)) {
              failed.add(name);

              return Effect.sync(() => {
                answer(response, 500, { message: "planted fault" });
              });
            }

            return Effect.sync(() => {
              events.push(
                `uploaded ${name} ticket=${ticket} caption=${textOf(form, "caption")}`
              );
              answer(response, 200, { id: `${name}-${events.length}`, ticket });
            });
          })
        )
      );
    },
  };
};
