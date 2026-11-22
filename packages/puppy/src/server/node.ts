import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import { refusalMessages } from "./refusal-messages.js";
import type {
  NodeHandlerArguments,
  NodeListener,
  NodeRequest,
  NodeResponse,
} from "./types.js";

const maxBodyBytes = 1024 ** 2;

class BodyRefused extends Data.TaggedError("BodyRefused")<{
  readonly reason: "unreadable" | "too_large";
  readonly cause?: unknown;
}> {}

const headersOf = ({ headers }: NodeRequest) => {
  const forwarded = new Headers();

  for (const [name, value] of Object.entries(headers)) {
    for (const item of [value ?? []].flat()) {
      forwarded.append(name, item);
    }
  }

  return forwarded;
};

const urlOf = (incoming: NodeRequest) => {
  const scheme =
    incoming.socket !== undefined && "encrypted" in incoming.socket
      ? "https"
      : "http";

  const path = incoming.originalUrl ?? incoming.url ?? "/";
  const { host } = incoming.headers;

  return (
    URL.parse(
      path,
      `${scheme}://${Predicate.isString(host) ? host : "localhost"}`
    ) ?? new URL(path, `${scheme}://localhost`)
  );
};

const joined = (chunks: Iterable<Uint8Array>, bytes: number) => {
  const body = new Uint8Array(bytes);
  let offset = 0;

  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return body;
};

const bodyOf = (incoming: NodeRequest) => {
  if (incoming.method === "GET" || incoming.method === "HEAD") {
    return Effect.succeed(null);
  }

  const { body } = incoming;

  if (incoming.readableEnded === true && body !== undefined) {
    if (Predicate.isString(body)) {
      return Effect.succeed(body);
    }

    return Effect.succeed(
      body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body)
    );
  }

  return Stream.fromAsyncIterable(
    incoming,
    (cause) => new BodyRefused({ cause, reason: "unreadable" })
  ).pipe(
    Stream.mapAccumEffect(
      () => 0,
      (bytes, chunk) =>
        bytes + chunk.byteLength > maxBodyBytes
          ? Effect.fail(new BodyRefused({ reason: "too_large" }))
          : Effect.succeed([bytes + chunk.byteLength, [chunk]] as const)
    ),
    Stream.runCollect,
    Effect.map((chunks) =>
      joined(
        chunks,
        chunks.reduce((bytes, chunk) => bytes + chunk.byteLength, 0)
      )
    )
  );
};

const answerEmpty = (outgoing: NodeResponse, status: number) =>
  Effect.sync(() => {
    if (!outgoing.headersSent) {
      outgoing.writeHead(status, {});
      outgoing.end();
    }
  });

const tooLarge = new TextEncoder().encode(
  JSON.stringify({
    code: "bad_input",
    detail: `puppy toNodeHandler stopped reading the request body past ${maxBodyBytes} bytes (1 MiB), and no request s3Upload sends is that large. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`,
    message: refusalMessages.bad_input,
  })
);

const answerTooLarge = (outgoing: NodeResponse) =>
  Effect.sync(() => {
    outgoing.writeHead(413, {
      connection: "close",
      "content-type": "application/json",
    });
    outgoing.end(tooLarge);
  });

const reported = (report: (cause: unknown) => void, cause: unknown) =>
  Effect.sync(() => {
    report(cause);
  }).pipe(
    Effect.catchDefect((threw) =>
      Effect.sync(() => {
        // @effect-diagnostics-next-line globalConsoleInEffect:off -- console.error is the documented reporter of last resort when onError throws
        console.error(cause, threw);
      })
    )
  );

export const toNodeHandler =
  <Context, Incoming extends NodeRequest = NodeRequest>(
    handler: (request: Request, context: Context) => Promise<Response>,
    ...[options]: NodeHandlerArguments<Context, Incoming>
  ): NodeListener<Incoming> =>
  (incoming, outgoing, next) => {
    Effect.runFork(
      Effect.gen(function* serveNode() {
        const body = yield* bodyOf(incoming);
        const derive = options?.context;

        const context =
          derive === undefined
            ? undefined
            : yield* Effect.promise(() => Promise.resolve(derive(incoming)));

        const response = yield* Effect.promise(() =>
          handler(
            new Request(urlOf(incoming), {
              body,
              headers: headersOf(incoming),
              method: incoming.method ?? "GET",
            }),
            // SAFETY: context is left out only when Context allows undefined, so context holds a Context.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rest tuple's conditional type erases Context
            context as Context
          )
        );

        const sent = yield* Effect.promise(() => response.arrayBuffer());

        outgoing.writeHead(
          response.status,
          Object.fromEntries(response.headers)
        );
        outgoing.end(new Uint8Array(sent));
      }).pipe(
        Effect.catchTag("BodyRefused", ({ reason }) =>
          reason === "too_large"
            ? answerTooLarge(outgoing)
            : answerEmpty(outgoing, 400)
        ),
        Effect.catchDefect((defect) =>
          next === undefined
            ? answerEmpty(outgoing, 500).pipe(
                Effect.andThen(
                  reported(options?.onError ?? console.error, defect)
                )
              )
            : reported(next, defect)
        )
      )
    );
  };
