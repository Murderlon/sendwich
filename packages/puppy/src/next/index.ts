import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type {
  FetchOptions,
  RouteMap,
  Router,
  ServeOptions,
} from "puppy/server";

class NextAdapterError extends Data.TaggedError("NextAdapterError")<{
  readonly cause: unknown;
}> {}

const handler =
  (handle: (request: Request) => Promise<Response>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- the public route handler returns the Effect runner's Promise
  (request: Request): Promise<Response> =>
    Effect.runPromise(
      Effect.tryPromise({
        catch: (cause) => new NextAdapterError({ cause }),
        // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
        try: () => handle(request),
      })
    );

export const toNextHandler = <Context, Routes extends RouteMap, ErrorData>(
  router: Router<Context, Routes, ErrorData>,
  options: FetchOptions<Context>
) => {
  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  const handle = handler((request) => router.fetch(request, options));

  return { GET: handle, OPTIONS: handle, POST: handle, PUT: handle };
};

export const toNextFileHandler = <Context, Routes extends RouteMap, ErrorData>(
  router: Router<Context, Routes, ErrorData>,
  options: ServeOptions<Context, Routes>
) => {
  void router.serve(new Request("http://localhost/"), options);

  // oxlint-disable-next-line typescript/promise-function-async -- this boundary forwards a public Promise while Effect owns asynchronous control flow
  return handler((request) => router.serve(request, options));
};
