// @effect-diagnostics-next-line nodeBuiltinImport:off -- this adapter bridges Node HTTP requests and responses
import type { IncomingMessage, ServerResponse } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node streams are the framework boundary
import { Readable } from "node:stream";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- pipeline preserves backpressure and handles disconnected responses
import { pipeline } from "node:stream/promises";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type {
  MaybePromise,
  RouteMap,
  Router,
  ServeOptions,
} from "puppy/server";

interface NodeOptions<Context, NodeRequest extends IncomingMessage> {
  readonly context: (
    request: NodeRequest,
    response: ServerResponse
  ) => MaybePromise<Context>;
}

class NodeAdapterError extends Data.TaggedError("NodeAdapterError")<{
  readonly cause: unknown;
}> {}

const isScheme = Schema.is(Schema.Literals(["http", "https"]));

const webRequest = (incoming: IncomingMessage, signal: AbortSignal) =>
  Effect.try({
    catch: (cause) => new NodeAdapterError({ cause }),
    try: () => {
      const headers = new Headers();

      for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
        headers.append(
          incoming.rawHeaders[index] ?? "",
          incoming.rawHeaders[index + 1] ?? ""
        );
      }

      const path =
        "originalUrl" in incoming && Predicate.isString(incoming.originalUrl)
          ? incoming.originalUrl
          : (incoming.url ?? "/");

      const socketProtocol = "encrypted" in incoming.socket ? "https" : "http";

      const protocol =
        "protocol" in incoming && isScheme(incoming.protocol)
          ? incoming.protocol
          : socketProtocol;

      const method = incoming.method ?? "GET";

      return new Request(
        `${protocol}://${headers.get("host") ?? "localhost"}${path}`,
        {
          body:
            method === "GET" || method === "HEAD"
              ? null
              : Readable.toWeb(incoming),
          duplex: "half",
          headers,
          method,
          signal,
        }
      );
    },
  });

const send = (response: Response, outgoing: ServerResponse) =>
  Effect.tryPromise({
    catch: (cause) => new NodeAdapterError({ cause }),
    // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
    try: () => {
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));

      if (response.body === null) {
        outgoing.end();

        return Promise.resolve();
      }

      return pipeline(Readable.fromWeb(response.body), outgoing);
    },
  });

const nodeHandler =
  <NodeRequest extends IncomingMessage>(
    handle: (
      request: NodeRequest,
      web: Request,
      response: ServerResponse
    ) => Promise<Response>
  ) =>
  // oxlint-disable-next-line typescript/promise-function-async -- the public handler returns the Effect runner's Promise
  (incoming: NodeRequest, outgoing: ServerResponse): Promise<void> => {
    const controller = new AbortController();

    const abort = () => {
      if (!outgoing.writableFinished) {
        controller.abort();
      }
    };

    incoming.once("aborted", abort);
    outgoing.once("close", abort);

    return Effect.runPromise(
      Effect.gen(function* handleNodeRequest() {
        if (
          incoming.method !== "GET" &&
          incoming.method !== "HEAD" &&
          "body" in incoming &&
          incoming.body !== undefined
        ) {
          const message =
            "The request body was already parsed. In Next Pages Router, export const config = { api: { bodyParser: false } }. In Express, mount puppy before body parsing middleware.";

          yield* send(
            Response.json(
              {
                code: "bad_input",
                data: { message },
                message,
                retryable: false,
              },
              { status: 400 }
            ),
            outgoing
          );

          return;
        }

        const request = yield* webRequest(incoming, controller.signal);

        const response = yield* Effect.tryPromise({
          catch: (cause) => new NodeAdapterError({ cause }),
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          try: () => handle(incoming, request, outgoing),
        });

        yield* send(response, outgoing);
      }).pipe(
        Effect.catchTag("NodeAdapterError", (failure) =>
          Effect.sync(() => {
            outgoing.destroy(
              new Error("puppy could not handle this request.", {
                cause: failure.cause,
              })
            );
          })
        ),
        Effect.ensuring(
          Effect.sync(() => {
            incoming.off("aborted", abort);
            outgoing.off("close", abort);
          })
        )
      )
    );
  };

export const toNodeHandler = <
  Context,
  Routes extends RouteMap,
  ErrorData,
  NodeRequest extends IncomingMessage = IncomingMessage,
>(
  router: Router<Context, Routes, ErrorData>,
  options: NodeOptions<Context, NodeRequest>
) =>
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  nodeHandler<NodeRequest>((incoming, request, outgoing) =>
    router.fetch(request, {
      // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
      context: () => options.context(incoming, outgoing),
    })
  );

export const toNodeFileHandler = <
  Context,
  Routes extends RouteMap,
  ErrorData,
  NodeRequest extends IncomingMessage = IncomingMessage,
>(
  router: Router<Context, Routes, ErrorData>,
  options: NodeOptions<Context, NodeRequest> &
    Pick<ServeOptions<Context, Routes>, "authorize">
) => {
  void router.serve(new Request("http://localhost/"), {
    authorize: options.authorize,
    context: () => {
      throw new TypeError(
        "File handler construction must not resolve request context."
      );
    },
  });

  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  return nodeHandler<NodeRequest>((incoming, request, outgoing) =>
    router.serve(request, {
      authorize: options.authorize,
      // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
      context: () => options.context(incoming, outgoing),
    })
  );
};
