// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the plain receiver over node:http
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the plain receiver over node:http
import type { IncomingMessage } from "node:http";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

const args = process.argv.slice(2);

const option = (name: string, fallback: string) =>
  args.flatMap((arg, index) =>
    arg === `--${name}` ? [args[index + 1] ?? ""] : []
  )[0] ?? fallback;

const say = (line: string) => {
  process.stdout.write(`${line}\n`);
};

class HarnessFailure extends Data.TaggedError("HarnessFailure")<{
  readonly cause: unknown;
}> {}

let plainCount = 0;

const plainPart = (value: string | File) =>
  Predicate.isString(value)
    ? JSON.stringify(value)
    : `${value.name} ${value.type === "" ? "untyped" : value.type} ${value.size}`;

const plainResponse = (request: Request) =>
  Effect.gen(function* receivePlain() {
    const url = new URL(request.url);
    const status = Number(url.searchParams.get("status") ?? "201");
    const type = request.headers.get("content-type") ?? "none";
    const key = request.headers.get("idempotency-key") ?? "none";

    const received = type.startsWith("multipart/form-data")
      ? yield* Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async, typescript/no-deprecated -- the Effect diagnostics forbid async functions, and the plain receiver reads multipart the way a small backend would, with the platform's own parser
          () => request.formData()
        ).pipe(
          Effect.map((form) =>
            [...form.entries()].map(
              ([name, value]) => `${name}=${plainPart(value)}`
            )
          )
        )
      : yield* Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
          () => request.arrayBuffer()
        ).pipe(Effect.map((body) => [`raw ${type} ${body.byteLength}`]));

    say(
      `plain ${request.method} ${received.join(" ")} idempotency=${key} auth=${request.headers.has("authorization") ? "yes" : "no"}`
    );

    if (status >= 300) {
      return Response.json(
        { message: `The plain receiver was asked to answer ${status}` },
        { status }
      );
    }

    plainCount += 1;

    return Response.json(
      { id: `plain-${plainCount}`, parts: received },
      { status }
    );
  });

const headersOf = (request: IncomingMessage) => {
  const headers = new Headers();

  for (const [name, value] of Object.entries(request.headers)) {
    for (const item of [value ?? []].flat()) {
      headers.append(name, item);
    }
  }

  return headers;
};

let dropsLeft = Number(option("drop-posts", "0"));

const dropped = (incoming: IncomingMessage) => {
  if (incoming.method !== "POST" || dropsLeft === 0) {
    return false;
  }

  dropsLeft -= 1;
  say(`fault dropped POST ${incoming.url ?? "/"} (${dropsLeft} drops left)`);
  incoming.socket.destroy();

  return true;
};

const handle = (incoming: IncomingMessage) =>
  Effect.gen(function* serve() {
    const method = incoming.method ?? "GET";
    const url = `http://${incoming.headers.host ?? "127.0.0.1"}${incoming.url ?? "/"}`;
    const streamed = method !== "GET" && method !== "HEAD";

    say(
      `request ${method} ${incoming.url ?? "/"} origin=${incoming.headers.origin ?? "none"}`
    );

    const chunks: AsyncIterable<Uint8Array> = incoming;

    const request = new Request(url, {
      body: streamed
        ? Stream.toReadableStream(
            Stream.fromAsyncIterable(
              chunks,
              (cause) => new HarnessFailure({ cause })
            )
          )
        : null,
      duplex: "half",
      headers: headersOf(incoming),
      method,
    });

    return new URL(url).pathname === "/api/plain" && streamed
      ? yield* plainResponse(request)
      : Response.json(
          { message: "The live harness serves only POST /api/plain" },
          { status: 404 }
        );
  });

const server = createServer((incoming, outgoing) => {
  if (dropped(incoming)) {
    return;
  }

  Effect.runFork(
    handle(incoming).pipe(
      Effect.flatMap((response) =>
        Effect.promise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
          () => response.text()
        ).pipe(
          Effect.flatMap((text) =>
            Effect.sync(() => {
              say(
                `response ${incoming.method ?? "GET"} ${incoming.url ?? "/"} ${response.status}`
              );
              outgoing.writeHead(
                response.status,
                Object.fromEntries(response.headers)
              );
              outgoing.end(text);
            })
          )
        )
      )
    )
  );
});

server.listen(Number(option("port", "0")), "127.0.0.1", () => {
  const address = server.address();

  const port =
    address === null || Predicate.isString(address) ? 0 : address.port;

  say(`puppy live harness ready on http://127.0.0.1:${port}`);
});
