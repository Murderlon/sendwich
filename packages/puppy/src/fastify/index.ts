// @effect-diagnostics-next-line nodeBuiltinImport:off -- Fastify exposes raw Node streams at the adapter boundary
import { Readable } from "node:stream";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  MaybePromise,
  RouteMap,
  Router,
  ServeOptions,
} from "puppy/server";

interface FastifyContext<Context> {
  readonly context: (
    request: FastifyRequest,
    reply: FastifyReply
  ) => MaybePromise<Context>;
}

interface FastifyOptions<
  Context,
  Routes extends RouteMap,
  ErrorData,
> extends FastifyContext<Context> {
  readonly router: Router<Context, Routes, ErrorData>;
  readonly serve?: FastifyContext<Context> &
    Pick<ServeOptions<Context, Routes>, "authorize"> & {
      readonly prefix: string;
    };
}

class FastifyAdapterError extends Data.TaggedError("FastifyAdapterError")<{
  readonly cause: unknown;
}> {}

const handler =
  <Context>(
    handle: (
      request: Request,
      context: () => MaybePromise<Context>
    ) => Promise<Response>,
    options: FastifyContext<Context>
  ) =>
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  (incoming: FastifyRequest, outgoing: FastifyReply) => {
    const controller = new AbortController();

    const abort = () => {
      if (!outgoing.raw.writableFinished) {
        controller.abort();
      }

      incoming.raw.off("aborted", abort);
      outgoing.raw.off("close", abort);
    };

    const cleanup = () => {
      incoming.raw.off("aborted", abort);
      outgoing.raw.off("close", abort);
    };

    incoming.raw.once("aborted", abort);
    outgoing.raw.once("close", abort);
    outgoing.raw.once("finish", cleanup);

    return Effect.runPromise(
      Effect.gen(function* handleFastifyRequest() {
        const request = yield* Effect.try({
          catch: (cause) => new FastifyAdapterError({ cause }),
          try: () => {
            const headers = new Headers();

            for (const [name, value] of Object.entries(incoming.headers)) {
              if (value !== undefined) {
                for (const part of Array.isArray(value) ? value : [value]) {
                  headers.append(name, part);
                }
              }
            }

            return new Request(
              `${incoming.protocol}://${incoming.host}${incoming.originalUrl}`,
              {
                body:
                  incoming.method === "GET" || incoming.method === "HEAD"
                    ? null
                    : Readable.toWeb(incoming.raw),
                duplex: "half",
                headers,
                method: incoming.method,
                signal: controller.signal,
              }
            );
          },
        });

        const response = yield* Effect.tryPromise({
          catch: (cause) => new FastifyAdapterError({ cause }),
          // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
          try: () =>
            // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
            handle(request, () => options.context(incoming, outgoing)),
        });

        outgoing
          .status(response.status)
          .headers(Object.fromEntries(response.headers));

        if (response.body === null) {
          outgoing.send();
        } else {
          outgoing.send(Readable.fromWeb(response.body));
        }

        return outgoing;
      })
    );
  };

export const puppyFastify = <Context, Routes extends RouteMap, ErrorData>(
  app: FastifyInstance,
  options: FastifyOptions<Context, Routes, ErrorData>,
  done: (error?: Error) => void
): void => {
  Effect.runSync(
    Effect.try({
      catch: (cause) => new FastifyAdapterError({ cause }),
      try: () => {
        const { router, serve } = options;

        if (serve !== undefined) {
          void router.serve(new Request("http://localhost/"), {
            authorize: serve.authorize,
            context: () => {
              throw new TypeError(
                "File handler construction must not resolve request context."
              );
            },
          });
          app.route({
            handler: handler(
              // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
              (request, context) =>
                router.serve(request, {
                  authorize: serve.authorize,
                  context,
                }),
              serve
            ),
            method: ["GET", "HEAD"],
            url: `${serve.prefix}/*`,
          });
        }

        app.removeAllContentTypeParsers();
        app.addContentTypeParser("*", (_request, payload, parsed) => {
          parsed(null, payload);
        });
        app.all(
          "/",
          handler(
            // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
            (request, context) => router.fetch(request, { context }),
            options
          )
        );
      },
    }).pipe(
      Effect.match({
        onFailure: (error) => {
          done(
            error.cause instanceof Error
              ? error.cause
              : new Error(
                  "puppyFastify registration failed. Check the route and serve configuration.",
                  { cause: error.cause }
                )
          );
        },
        onSuccess: () => {
          done();
        },
      })
    )
  );
};
