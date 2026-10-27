// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the router over node:http
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the router over node:http
import type { IncomingMessage, ServerResponse } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness streams served files into node:http responses
import { pipeline, Readable } from "node:stream";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { flow } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import {
  AlreadyExists,
  createPuppy,
  defineStorage,
  PuppyError,
  publicAccess,
  RefError,
} from "puppy/server";
import type { FilesApi, ObjectHead, PutOptions, Storage } from "puppy/server";
import { fsStorage } from "puppy/storage/fs";
import { memoryStorage } from "puppy/storage/memory";

const args = process.argv.slice(2);

const flag = (name: string): readonly string[] =>
  args.flatMap((arg, index) =>
    arg === `--${name}` ? [args[index + 1] ?? ""] : []
  );

const option = (name: string, fallback: string) => flag(name)[0] ?? fallback;

const say = (line: string) => {
  process.stdout.write(`${line}\n`);
};

const clockOffset = Number(option("clock-offset-ms", "0"));

if (clockOffset !== 0) {
  const realNow = Date.now.bind(Date);

  Date.now = () => realNow() + clockOffset;
  say(`clock offset ${clockOffset} ms`);
}

class HarnessFailure extends Data.TaggedError("HarnessFailure")<{
  readonly cause: unknown;
}> {}

const bytesOf = (body: ReadableStream<Uint8Array>) =>
  Stream.fromReadableStream({
    evaluate: () => body,
    onError: (cause) => new HarnessFailure({ cause }),
  });

const keyed = <A>(run: (key: string) => Effect.Effect<A, HarnessFailure>) =>
  flow(run, Effect.runPromise);

interface Tally {
  readonly kept: Uint8Array[];
  size: number;
}

const nullStorage = (): Storage => {
  const heads = new Map<string, ObjectHead>();
  const receipts = new Map<string, Uint8Array>();

  const put = (
    key: string,
    body: ReadableStream<Uint8Array>,
    { ifAbsent, type, uploadId }: PutOptions
  ) =>
    bytesOf(body).pipe(
      Stream.runFold(
        (): Tally => ({ kept: [], size: 0 }),
        (state, chunk) => {
          if (key.startsWith(".puppy/")) {
            state.kept.push(chunk);
          }

          state.size += chunk.byteLength;

          return state;
        }
      ),
      Effect.flatMap(({ kept, size }) => {
        if (ifAbsent && heads.has(key)) {
          return Effect.fail(new AlreadyExists(key));
        }

        heads.set(key, { size, type, uploadId });
        receipts.set(key, Buffer.concat(kept));
        say(`null storage counted ${size} bytes for ${key}`);

        return Effect.void;
      })
    );

  return defineStorage({
    delete: keyed((key) =>
      Effect.sync(() => {
        heads.delete(key);
      })
    ),
    get: keyed((key) =>
      Effect.sync(() => {
        const head = heads.get(key);

        return head === undefined
          ? null
          : {
              body: Stream.toReadableStream(
                Stream.make(receipts.get(key) ?? new Uint8Array())
              ),
              size: head.size,
              type: head.type,
              uploadId: head.uploadId,
            };
      })
    ),
    head: keyed((key) => Effect.sync(() => heads.get(key) ?? null)),
    id: "null",
    put: flow(put, Effect.runPromise),
    url: keyed(() => Effect.succeed(null)),
  });
};

const storageFor = (name: string): Storage => {
  switch (name) {
    case "fs": {
      return fsStorage({
        directory: option("dir", ".puppy-live"),
        publicUrl: "/files",
      });
    }

    case "null": {
      return nullStorage();
    }

    default: {
      return memoryStorage({ mount: "/files" });
    }
  }
};

const inner = storageFor(option("storage", "memory"));

const stall = flag("stall-after-publish").length > 0;

const stalled = (key: string) =>
  Effect.sync(() => {
    say(`stalled after publishing ${key}; kill the harness now`);
  }).pipe(Effect.andThen(Effect.never));

const storage = defineStorage({
  ...inner,
  put: flow(
    (key: string, body: ReadableStream<Uint8Array>, options: PutOptions) =>
      Effect.sync(() => {
        say(`storage put ${key} (${options.size} bytes, ${options.type})`);
      }).pipe(
        Effect.andThen(
          Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the inner storage's Promise to Effect
            () => inner.put(key, body, options)
          )
        ),
        Effect.andThen(
          stall && !key.startsWith(".puppy/") ? stalled(key) : Effect.void
        )
      ),
    Effect.runPromise
  ),
});

const hook =
  (route: string) =>
  ({
    file,
  }: {
    readonly file: { readonly id: string; readonly key: string };
  }) => {
    say(`hook onUploaded route=${route} id=${file.id} key=${file.key}`);

    return { route, savedKey: file.key };
  };

interface Context {
  readonly session: string | null;
}

const p = createPuppy<Context>()({
  cors: { origins: flag("allowed-origin") },
  secret: "the-live-harness-secret-of-at-least-32-bytes",
  storage,
});

const router = p.router({
  attachments: p
    .route({
      accept: {
        "application/pdf": { maxSize: "500MB" },
        "image/*": { maxSize: "8MB" },
      },
      maxFiles: 10,
    })
    .authorize(({ ctx }) => {
      say(`hook authorize route=attachments session=${ctx.session ?? "none"}`);

      return { owner: ctx.session };
    })
    .onUploaded(hook("attachments")),
  avatar: p
    .route({ accept: ["image/png"], maxSize: "4MB" })
    .authorize(() => {
      say("hook authorize route=avatar");

      return { userId: "live-user" };
    })
    .onUploaded(hook("avatar")),
  collide: p
    .route({ accept: ["image/png"] })
    .authorize(publicAccess)
    .key(() => "collide/fixed.png")
    .onUploaded(hook("collide")),
  gallery: p
    .route({ accept: { "image/*": { maxSize: "25MB" } }, maxFiles: 50 })
    .authorize(publicAccess)
    .onUploaded(hook("gallery")),
  private: p
    .route({ accept: ["image/png"] })
    .authorize(({ ctx }) => {
      say(`hook authorize route=private session=${ctx.session ?? "none"}`);

      if (ctx.session === null) {
        throw new PuppyError("forbidden", "Sign in to upload");
      }

      return { session: ctx.session };
    })
    .onUploaded(hook("private")),
  profile: p
    .route({ accept: ["image/webp"], maxFiles: 1, maxSize: "4MB" })
    .authorize(publicAccess)
    .onUploaded(hook("profile")),
  publicLogo: p
    .route({ accept: ["image/svg+xml"], maxSize: "1MB" })
    .authorize(publicAccess)
    .onUploaded(hook("publicLogo")),
});

// oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and serveFiles only hands the router's Promise to its caller
const serveFiles = (request: Request, session: string | null) =>
  router.serve(request, {
    authorize: {
      attachments: ({ claims, ctx }) => {
        say(
          `hook serve route=attachments owner=${claims.owner ?? "none"} session=${ctx.session ?? "none"}`
        );

        return claims.owner !== null && claims.owner === ctx.session;
      },
      avatar: publicAccess,
      gallery: publicAccess,
      profile: publicAccess,
      publicLogo: publicAccess,
    },
    context: () => ({ session }),
  });

if (flag("check-serve").length > 0) {
  void serveFiles(new Request("http://127.0.0.1/"), null);
  say(`serve map ok for mount ${storage.mount ?? "(none)"}`);
}

const isServed = (pathname: string) =>
  storage.mount !== undefined && pathname.startsWith(`${storage.mount}/`);

const streamOut = (response: Response, outgoing: ServerResponse) =>
  Effect.callback<undefined>((resume) => {
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));

    if (response.body === null) {
      outgoing.end();
      resume(Effect.undefined);

      return;
    }

    pipeline(Readable.fromWeb(response.body), outgoing, () => {
      resume(Effect.undefined);
    });
  });

const filesOf = new Map<string, FilesApi<unknown>>(
  Object.entries(router.files)
);

const settle = <Args extends readonly unknown[], A>(
  fn: (...params: Args) => Promise<A>,
  ...params: Args
) =>
  Effect.tryPromise({
    catch: (cause) => new HarnessFailure({ cause }),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the files API's Promise to Effect
    try: () => fn(...params),
  });

const formAction = (
  action: string,
  files: FilesApi<unknown>,
  form: FormData
): Effect.Effect<unknown, HarnessFailure> => {
  switch (action) {
    case "delete": {
      const key = form.get("key");

      return settle(files.delete, Predicate.isString(key) ? key : "").pipe(
        Effect.as({ deleted: true })
      );
    }

    case "verify-all": {
      return settle(files.verifyAll, form.getAll("ref"), { max: 10 });
    }

    default: {
      return settle(files.verify, form.get("ref"));
    }
  }
};

const formOf = (text: string) => {
  const form = new FormData();

  for (const [name, value] of new URLSearchParams(text)) {
    form.append(name, value);
  }

  return form;
};

const formResponse = (request: Request, action: string, route: string) =>
  Effect.gen(function* answerForm() {
    const files = filesOf.get(route);

    if (files === undefined) {
      return Response.json({ error: `no route ${route}` }, { status: 404 });
    }

    const text = yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
      () => request.text()
    );

    return yield* formAction(action, files, formOf(text)).pipe(
      Effect.match({
        onFailure: ({ cause }) =>
          Response.json(
            cause instanceof RefError ||
              cause instanceof PuppyError ||
              cause instanceof AlreadyExists
              ? {
                  code: cause instanceof AlreadyExists ? null : cause.code,
                  error: cause.name,
                  message: cause.message,
                }
              : { error: String(cause) },
            { status: 400 }
          ),
        onSuccess: (value) => Response.json(value),
      })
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

const sessionOf = (request: IncomingMessage): string | null =>
  /(?:^|;\s*)session=(?<session>[^;]+)/u.exec(request.headers.cookie ?? "")
    ?.groups?.session ?? null;

let dropsLeft = Number(option("drop-puts", "0"));

let putsInFlight = 0;

const dropped = (incoming: IncomingMessage) => {
  if (incoming.method !== "PUT" || dropsLeft === 0) {
    return false;
  }

  dropsLeft -= 1;
  say(`fault dropped PUT ${incoming.url ?? "/"} (${dropsLeft} drops left)`);
  incoming.socket.destroy();

  return true;
};

const handle = (incoming: IncomingMessage, outgoing: ServerResponse) =>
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

    const { pathname } = new URL(url);

    if (isServed(pathname)) {
      const served = yield* Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the router's Promise to Effect
        () => serveFiles(request, sessionOf(incoming))
      );

      say(`response ${method} ${incoming.url ?? "/"} ${served.status}`);

      yield* streamOut(served, outgoing);

      return;
    }

    const form =
      /^\/form\/(?<action>verify|verify-all|delete)\/(?<route>[^/?]+)$/u.exec(
        pathname
      )?.groups;

    if (method === "PUT") {
      putsInFlight += 1;
      say(`puts in flight ${putsInFlight}`);
    }

    const response =
      form?.action === undefined || form.route === undefined
        ? yield* Effect.promise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the router's Promise to Effect
            () =>
              router.fetch(request, {
                context: () => {
                  say("hook context");

                  return { session: sessionOf(incoming) };
                },
              })
          )
        : yield* formResponse(request, form.action, form.route);

    const text = yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
      () => response.text()
    );

    if (method === "PUT") {
      putsInFlight -= 1;
    }

    say(`response ${method} ${incoming.url ?? "/"} ${response.status}`);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(text);
  });

const server = createServer((incoming, outgoing) => {
  if (!dropped(incoming)) {
    Effect.runFork(handle(incoming, outgoing));
  }
});

server.listen(Number(option("port", "0")), "127.0.0.1", () => {
  const address = server.address();

  const port =
    address === null || Predicate.isString(address) ? 0 : address.port;

  say(`storage ${storage.id}${stall ? " (stall after publish)" : ""}`);
  say(`puppy live harness ready on http://127.0.0.1:${port}`);
});
