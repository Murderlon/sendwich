// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process, and its disk storage must survive kill -9
import * as fs from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the router over node:http
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the live harness is a Node process that serves the router over node:http
import type { IncomingMessage, ServerResponse } from "node:http";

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
            };
      })
    ),
    head: keyed((key) => Effect.sync(() => heads.get(key) ?? null)),
    id: "null",
    put: flow(put, Effect.runPromise),
    url: keyed(() => Effect.succeed(null)),
  });
};

const diskStorage = (directory: string): Storage => {
  fs.mkdirSync(directory, { recursive: true });

  const pathOf = (key: string) => `${directory}/${encodeURIComponent(key)}`;

  const read = (key: string) =>
    Effect.sync(() => {
      if (!fs.existsSync(pathOf(key))) {
        return null;
      }

      const file = fs.readFileSync(pathOf(key));
      const split = file.indexOf(10);

      const [type = "", uploadId = ""] = file
        .subarray(0, split)
        .toString("utf-8")
        .split(" ");

      return {
        bytes: new Uint8Array(file.subarray(split + 1)),
        type,
        uploadId,
      };
    });

  const put = (
    key: string,
    body: ReadableStream<Uint8Array>,
    { type, uploadId }: PutOptions
  ) =>
    Stream.mkUint8Array(bytesOf(body)).pipe(
      Effect.flatMap((bytes) =>
        Effect.try({
          catch: (cause) =>
            Predicate.hasProperty(cause, "code") && cause.code === "EEXIST"
              ? new AlreadyExists(key)
              : new HarnessFailure({ cause }),
          try: () => {
            const temporary = `${pathOf(key)}.${uploadId}.tmp`;

            fs.writeFileSync(
              temporary,
              Buffer.concat([Buffer.from(`${type} ${uploadId}\n`), bytes])
            );
            fs.linkSync(temporary, pathOf(key));
            fs.rmSync(temporary);
          },
        })
      )
    );

  return defineStorage({
    delete: keyed((key) =>
      Effect.sync(() => {
        fs.rmSync(pathOf(key), { force: true });
      })
    ),
    get: keyed((key) =>
      Effect.map(read(key), (object) =>
        object === null
          ? null
          : {
              body: Stream.toReadableStream(Stream.make(object.bytes)),
              size: object.bytes.byteLength,
              type: object.type,
            }
      )
    ),
    head: keyed((key) =>
      Effect.map(read(key), (object) =>
        object === null
          ? null
          : {
              size: object.bytes.byteLength,
              type: object.type,
              uploadId: object.uploadId,
            }
      )
    ),
    id: "disk",
    mount: "/files",
    put: flow(put, Effect.runPromise),
    url: keyed((key) =>
      Effect.succeed(
        `/files/${key.split("/").map(encodeURIComponent).join("/")}`
      )
    ),
  });
};

const storageFor = (name: string): Storage => {
  switch (name) {
    case "disk": {
      return diskStorage(option("dir", ".puppy-live"));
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
        "application/pdf": { maxSize: "300MB" },
        "image/*": { maxSize: "8MB" },
      },
      maxFiles: 10,
    })
    .authorize(() => {
      say("hook authorize route=attachments");

      return {};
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

    const form =
      /^\/form\/(?<action>verify|verify-all|delete)\/(?<route>[^/?]+)$/u.exec(
        new URL(url).pathname
      )?.groups;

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

    say(`response ${method} ${incoming.url ?? "/"} ${response.status}`);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(text);
  });

const server = createServer((incoming, outgoing) => {
  Effect.runFork(handle(incoming, outgoing));
});

server.listen(Number(option("port", "0")), "127.0.0.1", () => {
  const address = server.address();

  const port =
    address === null || Predicate.isString(address) ? 0 : address.port;

  say(`storage ${storage.id}${stall ? " (stall after publish)" : ""}`);
  say(`puppy live harness ready on http://127.0.0.1:${port}`);
});
