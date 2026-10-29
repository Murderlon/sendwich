import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import * as fc from "fast-check";
import type { S3Request, SignedRequest } from "puppy/client";
import { vi } from "vitest";

export const endpoint = "https://api.example.com/photos";

export const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

export const jpeg = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

export const pngFile = (name = "me.png", bytes: Uint8Array = png) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

export const textFile = (name: string, type: string, size = 4) =>
  new File(["x".repeat(size)], name, { type });

export const s3Bucket = "https://photos.s3.us-east-1.amazonaws.com";

const queryOf = (request: S3Request) => {
  switch (request.operation) {
    case "putObject": {
      return "";
    }

    case "createMultipartUpload": {
      return "uploads&";
    }

    case "uploadPart": {
      return `partNumber=${request.partNumber}&uploadId=${request.uploadId}&`;
    }

    case "completeMultipartUpload":
    case "abortMultipartUpload": {
      return `uploadId=${request.uploadId}&`;
    }

    default: {
      return request satisfies never;
    }
  }
};

export const presignedFor = (request: S3Request): SignedRequest => ({
  url: `${s3Bucket}/${request.key}?${queryOf(request)}X-Amz-Signature=s`,
});

export type Answer =
  | { readonly status: number; readonly body: Schema.Json }
  | "hold"
  | "drop";

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly name: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly state: () => "open" | "aborted" | number | "dropped";
  readonly progress: (loaded: number) => void;
  readonly respond: (status: number, body: Schema.Json) => void;
  readonly reply: (
    status: number,
    text: string,
    headers: Readonly<Record<string, string>>
  ) => void;
  readonly drop: () => void;
}

const fieldsOf = (body: Blob | FormData | string) =>
  body instanceof FormData
    ? Object.fromEntries(
        [...body.entries()].flatMap(([name, value]) =>
          Predicate.isString(value) ? [[name, value]] : []
        )
      )
    : {};

const nameOf = (body: Blob | FormData | string) => {
  const file = body instanceof FormData ? body.get("file") : body;

  return file instanceof File ? file.name : "";
};

export const echo = (sent: Sent): Answer => ({
  body: { name: sent.name, ...sent.fields },
  status: 200,
});

export const receiver = (answer: (sent: Sent) => Answer = echo) => {
  const sent: Sent[] = [];

  class FakeXhr {
    status = 0;
    responseText = "";
    responseHeaders = "";
    withCredentials = false;
    method = "";
    url = "";
    state: ReturnType<Sent["state"]> = "open";
    readonly listeners = new Map<string, (loaded: number) => void>();
    readonly upload = {
      addEventListener: (
        type: "progress",
        listener: (event: { readonly loaded: number }) => void
      ) => {
        this.listeners.set(type, (loaded) => {
          listener({ loaded });
        });
      },
    };

    addEventListener(type: string, listener: () => void) {
      this.listeners.set(type, listener);
    }

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader() {
      return this;
    }

    getAllResponseHeaders() {
      return this.responseHeaders;
    }

    send(body: Blob | FormData | string) {
      const settle = (next: number | "dropped", event: "load" | "error") => {
        if (this.state === "open") {
          this.state = next;
          this.listeners.get(event)?.(0);
        }
      };

      const entry: Sent = {
        drop: () => {
          settle("dropped", "error");
        },
        fields: fieldsOf(body),
        method: this.method,
        name: nameOf(body),
        progress: (loaded) => {
          if (this.state === "open") {
            this.listeners.get("progress")?.(loaded);
          }
        },
        reply: (status, text, headers) => {
          this.status = status;
          this.responseText = text;
          this.responseHeaders = Object.entries(headers)
            .map(([name, value]) => `${name}: ${value}`)
            .join("\r\n");
          settle(status, "load");
        },
        respond: (status, reply) => {
          entry.reply(status, JSON.stringify(reply), {
            "content-type": "application/json",
          });
        },
        state: () => this.state,
        url: this.url,
      };

      sent.push(entry);

      const reply = answer(entry);

      if (reply !== "hold") {
        queueMicrotask(() => {
          if (reply === "drop") {
            entry.drop();
          } else {
            entry.respond(reply.status, reply.body);
          }
        });
      }
    }

    abort() {
      if (this.state === "open") {
        this.state = "aborted";
      }
    }
  }

  vi.stubGlobal("XMLHttpRequest", FakeXhr);

  return {
    log: () =>
      sent.map((entry) => `${entry.method} ${entry.name} ${entry.state()}`),
    open: () => sent.filter((entry) => entry.state() === "open"),
    sent,
  };
};

export const run = <Args extends readonly unknown[], A>(
  call: (...args: Args) => Promise<A>,
  ...args: Args
): Effect.Effect<A> =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the client's Promise to Effect
    () => call(...args)
  );

interface Watched<Snapshot> {
  readonly subscribe: (listener: (snapshot: Snapshot) => void) => () => void;
  readonly getSnapshot: () => Snapshot;
}

export const until = <Snapshot>(
  uploader: Watched<Snapshot>,
  ready: (snapshot: Snapshot) => boolean
) =>
  Effect.gen(function* waitForSnapshot() {
    const reached = yield* Deferred.make<Snapshot>();

    const check = (snapshot: Snapshot) => {
      if (ready(snapshot)) {
        Deferred.doneUnsafe(reached, Effect.succeed(snapshot));
      }
    };

    const stop = uploader.subscribe(check);

    check(uploader.getSnapshot());

    return yield* Deferred.await(reached).pipe(
      Effect.ensuring(Effect.sync(stop))
    );
  });

export const poll = (ready: () => boolean) =>
  Effect.repeat(Effect.yieldNow, { until: () => ready() });

export const quiet = Effect.repeat(Effect.yieldNow, { times: 20 });

export const fakeTime = Effect.acquireRelease(
  Effect.sync(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  }),
  () =>
    Effect.sync(() => {
      vi.useRealTimers();
    })
);

export const advance = (millis: number) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the fake timers' Promise to Effect
    () => vi.advanceTimersByTimeAsync(millis)
  ).pipe(Effect.andThen(quiet));

// oxlint-disable promise/avoid-new -- a step the test releases by hand needs a Promise it resolves later
export const gate = <A>() => {
  const opened: ((value: A) => void)[] = [];

  // @effect-diagnostics-next-line newPromise:off -- a step the test releases by hand needs a Promise it resolves later
  const promise = new Promise<A>((resolve) => {
    opened.push(resolve);
  });

  return {
    open: (value: A) => {
      for (const resolve of opened) {
        resolve(value);
      }
    },
    promise,
  };
};
// oxlint-enable promise/avoid-new

export const rethrown = Effect.gen(function* captureMicrotasks() {
  const thrown: unknown[] = [];
  const scheduled = globalThis.queueMicrotask;

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
        scheduled(() => {
          const ran = Result.try(task);

          if (Result.isFailure(ran)) {
            thrown.push(ran.failure);
          }
        });
      })
    ),
    (spy) =>
      Effect.sync(() => {
        spy.mockRestore();
      })
  );

  return thrown;
});

interface Job<A> {
  readonly value: A;
  readonly settle: (failure: string | null) => void;
}

// oxlint-disable promise/avoid-new -- fast-check awaits each property run, and the queue worker settles the Promise from the test fiber
const enqueue =
  <A>(jobs: Queue.Queue<Job<A>>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- fast-check awaits each property run, and the queue worker settles it from the test fiber
  (value: A): Promise<void> =>
    // @effect-diagnostics-next-line newPromise:off -- fast-check awaits each property run, and the queue worker settles it from the test fiber
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(jobs, {
        settle: (failure) => {
          if (failure === null) {
            resolve();
          } else {
            reject(new Error(failure));
          }
        },
        value,
      });
    });
// oxlint-enable promise/avoid-new

export const modelCheck = <A>(
  arbitrary: fc.Arbitrary<A>,
  check: (value: A) => Effect.Effect<void>,
  parameters: fc.Parameters<[A]>
) =>
  Effect.gen(function* checkGenerated() {
    const jobs = yield* Queue.unbounded<Job<A>>();

    yield* Queue.take(jobs).pipe(
      Effect.flatMap((job) =>
        check(job.value).pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.sync(() => {
              job.settle(
                Exit.isSuccess(exit) ? null : Cause.pretty(exit.cause)
              );
            })
          )
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );

    yield* Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands fast-check's Promise to Effect
      () => fc.assert(fc.asyncProperty(arbitrary, enqueue(jobs)), parameters)
    );
  });
