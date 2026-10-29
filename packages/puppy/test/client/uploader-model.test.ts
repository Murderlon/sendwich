import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import { absurd, constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import { TestClock } from "effect/testing";
import * as fc from "fast-check";

import type { Json } from "#protocol";
import { authorizeRequest, decodeJson } from "#protocol";

import type { UploadFailure } from "../../src/client/failure.js";
import { networkFailure } from "../../src/client/failure.js";
import { defaultMessages } from "../../src/client/lifecycle.js";
import type { Snapshot } from "../../src/client/lifecycle.js";
import type { JsonMeta } from "../../src/client/requests.js";
import { puppyStrategy } from "../../src/client/requests.js";
import { openUploader } from "../../src/client/store.js";
import type { Reply, TransportPort } from "../../src/client/transport.js";
import type { Transform, Uploader } from "../../src/client/types.js";
import { endpoint, png } from "./fixtures.js";

type Kind = "ok" | "type" | "size";

type Via = "direct" | "listener";

type Command =
  | { readonly kind: "add"; readonly files: readonly Kind[] }
  | {
      readonly kind: "upload" | "reset" | "cancelAll" | "dismissAll";
      readonly via: Via;
    }
  | { readonly kind: "configured" | "elapse" }
  | {
      readonly kind: "cancel" | "retry" | "remove" | "dismiss";
      readonly pick: number;
      readonly via: Via;
    }
  | {
      readonly kind: "authorize" | "transformed" | "network";
      readonly pick: number;
    }
  | { readonly kind: "succeed"; readonly pick: number }
  | {
      readonly kind: "server";
      readonly pick: number;
      readonly status: 503 | 415;
    }
  | {
      readonly kind: "bucket";
      readonly pick: number;
      readonly status: 412 | 403 | 413;
    };

interface Sequence {
  readonly held: boolean;
  readonly transform: boolean;
  readonly direct: boolean;
  readonly commands: readonly Command[];
}

type Status = Snapshot<Json, JsonMeta, "verified">["files"][number]["status"];

interface Added {
  readonly name: string;
  readonly kind: Kind;
}

type Stage = "put" | "complete";

interface ModelFile {
  readonly name: string;
  readonly kind: Kind;
  readonly status: Status;
  readonly tries: number;
  readonly code: string | null;
  readonly authorizing: number | null;
  readonly backoff: boolean;
  readonly stage: Stage;
}

interface Model {
  readonly files: readonly ModelFile[];
  readonly rejections: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
  readonly batches: readonly (readonly string[])[];
  readonly groups: readonly (readonly string[])[];
  readonly config: boolean;
  readonly pending: readonly (readonly Added[])[];
  readonly waiting: boolean;
}

const concurrency = 2;

const attempts = 3;

const maxFiles = 4;

const config = {
  gallery: {
    accept: [{ maxSize: 1000, pattern: "image/png" }],
    inputRequired: false,
    maxFiles,
  },
};

const fileOf = (kind: Kind, name: string): File => {
  switch (kind) {
    case "type": {
      return new File([png], name, { type: "application/pdf" });
    }

    case "size": {
      return new File([new Uint8Array(1001)], name, { type: "image/png" });
    }

    case "ok": {
      return new File([png], name, { type: "image/png" });
    }

    default: {
      return absurd(kind);
    }
  }
};

const reply = (status: number, body: Json): Reply => ({
  headers: new Headers(),
  status,
  text: JSON.stringify(body),
});

interface Pending {
  readonly name: string;
  readonly stage: Stage;
  readonly done: Deferred.Deferred<Reply, UploadFailure>;
}

interface Authorizing {
  readonly names: readonly string[];
  readonly done: Deferred.Deferred<Reply>;
}

interface Preparing {
  readonly name: string;
  readonly release: () => void;
}

const without = <A>(list: A[], entry: A) => {
  const index = list.indexOf(entry);

  if (index !== -1) {
    list.splice(index, 1);
  }
};

const namesIn = (text: string) =>
  Result.match(decodeJson(authorizeRequest)(text), {
    onFailure: () => [],
    onSuccess: ({ files }) => files.map(({ name }) => name),
  });

const bucket = "https://bucket.test";

const presignedFor = (name: string) => ({
  "content-type": "image/png",
  "if-none-match": "*",
  "x-amz-meta-puppy-upload-id": `server-${name}`,
});

const grantsFor = (names: readonly string[], direct: boolean) =>
  reply(200, {
    files: names.map((name) => ({
      id: `server-${name}`,
      target: direct
        ? {
            headers: presignedFor(name),
            kind: "direct",
            method: "PUT",
            url: `${bucket}/gallery/${name}?sig=1`,
          }
        : { kind: "handler", method: "PUT", url: `${endpoint}?route=gallery` },
      token: `token-${name}`,
    })),
  });

const tokenName = (token: string | null) =>
  token?.startsWith("token-") === true ? token.slice("token-".length) : "";

// oxlint-disable promise/avoid-new -- a transform held until the model releases it, or until the store aborts it, needs a Promise settled from outside
const heldTransform =
  (preparing: Preparing[]): Transform =>
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the transform contract returns a Promise
  (file, { signal }) =>
    // @effect-diagnostics-next-line newPromise:off -- the model releases the transform by hand, and the store's signal rejects it
    new Promise<File>((resolve, reject) => {
      const entry: Preparing = {
        name: file.name,
        release: () => {
          without(preparing, entry);
          resolve(file);
        },
      };

      preparing.push(entry);
      signal.addEventListener(
        "abort",
        () => {
          without(preparing, entry);
          reject(new Error("The store aborted the transform"));
        },
        { once: true }
      );
    });
// oxlint-enable promise/avoid-new

const fakeServer = (held: boolean, direct: boolean) => {
  const pending: Pending[] = [];
  const posts: Authorizing[] = [];
  const preparing: Preparing[] = [];
  const gets: Deferred.Deferred<Reply>[] = [];
  const violations: string[] = [];
  const stored = new Set<string>();

  const violated = (holds: boolean, message: string) => {
    if (!holds) {
      violations.push(message);
    }
  };

  const holdGet = Effect.gen(function* holdConfig() {
    const done = yield* Deferred.make<Reply>();

    gets.push(done);

    return yield* Deferred.await(done).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          without(gets, done);
        })
      )
    );
  });

  const holdPending = (name: string, stage: Stage) =>
    Effect.gen(function* holdRequest() {
      const done = yield* Deferred.make<Reply, UploadFailure>();
      const entry = { done, name, stage };

      pending.push(entry);

      return yield* Deferred.await(done).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            without(pending, entry);
          })
        )
      );
    });

  const holdPost = (names: readonly string[]) =>
    Effect.gen(function* holdAuthorize() {
      const done = yield* Deferred.make<Reply>();
      const entry = { done, names };

      for (const name of names) {
        stored.delete(name);
      }

      posts.push(entry);

      return yield* Deferred.await(done).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            without(posts, entry);
          })
        )
      );
    });

  const port: TransportPort = {
    send: (request) => {
      if (request.method === "GET") {
        return held ? holdGet : Effect.succeed(reply(200, config));
      }

      const url = new URL(request.url);

      if (url.searchParams.get("action") === "complete") {
        const name = tokenName(request.headers.get("x-puppy-token"));

        violated(
          stored.has(name),
          `${name}: complete was posted before the bucket accepted the PUT`
        );
        violated(
          url.searchParams.get("route") === "gallery" &&
            request.headers.get("origin") === new URL(endpoint).origin,
          `${name}: complete was posted without the route and the origin`
        );

        return holdPending(name, "complete");
      }

      return Effect.promise(
        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the body's Promise to Effect
        () => request.text()
      ).pipe(Effect.flatMap((text) => holdPost(namesIn(text))));
    },
    upload: ({ body, credentials, headers, stream, url }) => {
      const name = body instanceof File ? body.name : "";

      if (url.origin === bucket) {
        violated(
          Equal.equals(headers, presignedFor(name)) &&
            credentials === "omit" &&
            !stream,
          `${name}: the bucket PUT carried ${JSON.stringify(headers)} with credentials ${credentials}, stream ${String(stream)}`
        );
      } else {
        violated(
          headers["x-puppy-token"] === `token-${name}`,
          `${name}: the handler PUT carried no token`
        );
      }

      return holdPending(name, "put");
    },
  };

  const accept = (entry: Pending, status: number) => {
    if (direct && entry.stage === "put") {
      stored.add(entry.name);

      return Deferred.succeed(entry.done, reply(status, null));
    }

    return Deferred.succeed(
      entry.done,
      reply(200, {
        id: `server-${entry.name}`,
        key: `gallery/${entry.name}`,
        ref: `ref.${entry.name}`,
        result: { name: entry.name },
        url: null,
      })
    );
  };

  return {
    accept,
    direct,
    gets,
    pending,
    port,
    posts,
    preparing,
    transform: heldTransform(preparing),
    violations,
  };
};

type Server = ReturnType<typeof fakeServer>;

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

const elapse = TestClock.adjust("5 seconds").pipe(Effect.andThen(settle));

const active: ReadonlySet<Status> = new Set([
  "preparing",
  "queued",
  "uploading",
]);

const statusOf = (files: readonly ModelFile[]) => {
  if (files.some((file) => active.has(file.status))) {
    return "busy";
  }

  return files.length === 0 || files.some((file) => file.status === "idle")
    ? "idle"
    : "complete";
};

const pump = (files: readonly ModelFile[]): readonly ModelFile[] => {
  let free =
    concurrency - files.filter((file) => file.status === "uploading").length;

  return files.map((file) => {
    if (file.status !== "queued" || file.authorizing !== null || free === 0) {
      return file;
    }

    free -= 1;

    return { ...file, backoff: false, status: "uploading", tries: 1 };
  });
};

const startBatch = (model: Model, names: ReadonlySet<string>): Model => {
  if (names.size === 0) {
    return model;
  }

  const batch = model.batches.length;

  return {
    ...model,
    batches: [
      ...model.batches,
      model.files
        .filter((file) => names.has(file.name))
        .map(({ name }) => name),
    ],
    files: model.files.map((file) =>
      names.has(file.name)
        ? {
            ...file,
            authorizing: batch,
            code: null,
            stage: "put",
            status: "queued",
            tries: 0,
          }
        : file
    ),
  };
};

const namesWith = (model: Model, status: Status) =>
  new Set(
    model.files.flatMap((file) => (file.status === status ? [file.name] : []))
  );

const finish = (model: Model): Model => {
  const started =
    model.waiting &&
    model.pending.length === 0 &&
    !model.files.some((file) => file.status === "preparing")
      ? { ...startBatch(model, namesWith(model, "idle")), waiting: false }
      : model;

  return { ...started, files: pump(started.files) };
};

const change = (
  model: Model,
  name: string | undefined,
  to: (file: ModelFile) => ModelFile
): Model => ({
  ...model,
  files: model.files.map((file) => (file.name === name ? to(file) : file)),
});

const failed =
  (code: string, final = code === "invalid_type") =>
  (file: ModelFile): ModelFile =>
    file.tries < attempts && !final
      ? { ...file, backoff: true, tries: file.tries + 1 }
      : { ...file, code, status: "failed" };

const added = (
  model: Model,
  files: readonly Added[],
  transform: boolean
): Model => {
  if (!model.config) {
    return { ...model, pending: [...model.pending, files] };
  }

  const passed = transform ? files : files.filter(({ kind }) => kind === "ok");
  const accepted = passed.slice(0, Math.max(0, maxFiles - model.files.length));

  return {
    ...model,
    files: [
      ...model.files,
      ...accepted.map(({ kind, name }) => ({
        authorizing: null,
        backoff: false,
        code: null,
        kind,
        name,
        stage: "put" as const,
        status: transform ? ("preparing" as const) : ("idle" as const),
        tries: 0,
      })),
    ],
    groups: transform
      ? [...model.groups, accepted.map(({ name }) => name)]
      : model.groups,
    rejections: [
      ...(transform
        ? []
        : files.flatMap(({ kind, name }) =>
            kind === "ok" ? [] : [{ name, reason: kind }]
          )),
      ...passed
        .slice(accepted.length)
        .map(({ name }) => ({ name, reason: "count" })),
    ],
  };
};

const transformed = (model: Model, preparing: Preparing | undefined): Model => {
  const target = model.files.find(
    (file) => file.name === preparing?.name && file.status === "preparing"
  );

  if (target === undefined) {
    return model;
  }

  return target.kind === "ok"
    ? change(model, target.name, (file) => ({ ...file, status: "idle" }))
    : {
        ...model,
        files: model.files.filter((file) => file !== target),
        rejections: [
          ...model.rejections,
          { name: target.name, reason: target.kind },
        ],
      };
};

const granted = (model: Model, post: Authorizing | undefined): Model => {
  const batch = model.batches.findLastIndex(
    (sent) => sent.join(",") === post?.names.join(",")
  );

  return {
    ...model,
    files: model.files.map((file) =>
      file.authorizing === batch && batch !== -1
        ? { ...file, authorizing: null }
        : file
    ),
  };
};

const view = (snapshot: Snapshot<Json, JsonMeta, "verified">) => ({
  files: snapshot.files.map((file) => ({
    attempts: file.status === "failed" ? file.attempts : null,
    code: file.status === "failed" ? file.error.code : null,
    name: file.name,
    status: file.status,
  })),
  refs: snapshot.refs.length,
  rejections: snapshot.rejections.map((rejection) => ({
    name: rejection.file.name,
    reason: rejection.reason,
  })),
  status: snapshot.status,
});

const expected = (model: Model) => ({
  files: model.files.map((file) => ({
    attempts: file.status === "failed" ? file.tries : null,
    code: file.status === "failed" ? file.code : null,
    name: file.name,
    status: file.status,
  })),
  refs: model.files.filter((file) => file.status === "complete").length,
  rejections: model.rejections,
  status: statusOf(model.files),
});

const authorizing = (model: Model) =>
  model.batches
    .filter((_names, batch) =>
      model.files.some((file) => file.authorizing === batch)
    )
    .map((names) => names.join(","))
    .toSorted();

const transforming = (model: Model) =>
  model.groups
    .flatMap((group) => {
      const first = group.find((name) =>
        model.files.some(
          (file) => file.name === name && file.status === "preparing"
        )
      );

      return first === undefined ? [] : [first];
    })
    .toSorted();

interface Step {
  readonly command: Command;
  readonly target: number;
  readonly added: readonly Added[];
  readonly put: Pending | undefined;
  readonly post: Authorizing | undefined;
  readonly preparing: Preparing | undefined;
  readonly get: Deferred.Deferred<Reply> | undefined;
}

const uploaded = (model: Model): Model =>
  model.pending.length > 0 ||
  model.files.some((file) => file.status === "preparing")
    ? { ...model, waiting: true }
    : startBatch(model, namesWith(model, "idle"));

const stopped = (file: ModelFile): ModelFile =>
  active.has(file.status)
    ? { ...file, authorizing: null, status: "canceled" }
    : file;

const canceled = (model: Model, target: ModelFile | undefined): Model =>
  change(model, target?.name, stopped);

const configured = (model: Model, transform: boolean): Model => {
  if (model.config) {
    return model;
  }

  let admitted: Model = { ...model, config: true, pending: [] };

  for (const files of model.pending) {
    admitted = added(admitted, files, transform);
  }

  return admitted;
};

const retried = (model: Model, target: ModelFile | undefined): Model =>
  target?.status === "failed"
    ? startBatch(model, new Set([target.name]))
    : model;

const atBucket = (model: Model, direct: boolean, name: string | undefined) =>
  direct &&
  model.files.some((file) => file.name === name && file.stage === "put");

type Replied = Extract<
  Command,
  { readonly kind: "server" | "succeed" | "bucket" }
>;

const replied = (
  model: Model,
  direct: boolean,
  put: string | undefined,
  command: Replied
): Model => {
  const putting = atBucket(model, direct, put);

  switch (command.kind) {
    case "server": {
      if (command.status === 503) {
        return change(model, put, failed("server"));
      }

      return change(
        model,
        put,
        putting ? failed("server", true) : failed("invalid_type")
      );
    }

    case "succeed": {
      return change(model, put, (file) =>
        putting
          ? { ...file, stage: "complete" }
          : { ...file, status: "complete" }
      );
    }

    case "bucket": {
      if (!putting) {
        return model;
      }

      return change(model, put, (file) =>
        command.status === 412
          ? { ...file, stage: "complete" }
          : failed(command.status === 403 ? "server" : "too_large", true)(file)
      );
    }

    default: {
      return absurd(command);
    }
  }
};

const nextModel = (
  model: Model,
  step: Step,
  { direct, transform }: Sequence
): Model => {
  const target = model.files[step.target];
  const put = step.put?.name;

  switch (step.command.kind) {
    case "add": {
      return added(model, step.added, transform);
    }

    case "upload": {
      return uploaded(model);
    }

    case "reset": {
      return { ...model, files: [], pending: [], rejections: [] };
    }

    case "cancel": {
      return canceled(model, target);
    }

    case "cancelAll": {
      return { ...model, files: model.files.map(stopped), pending: [] };
    }

    case "configured": {
      return configured(model, transform);
    }

    case "elapse": {
      return {
        ...model,
        files: model.files.map((file) => ({ ...file, backoff: false })),
      };
    }

    case "remove": {
      return {
        ...model,
        files: model.files.filter((file) => file !== target),
      };
    }

    case "retry": {
      return retried(model, target);
    }

    case "dismiss": {
      const dismissed =
        step.command.pick % Math.max(1, model.rejections.length);

      return {
        ...model,
        rejections: model.rejections.filter((_, index) => index !== dismissed),
      };
    }

    case "dismissAll": {
      return { ...model, rejections: [] };
    }

    case "authorize": {
      return granted(model, step.post);
    }

    case "transformed": {
      return transformed(model, step.preparing);
    }

    case "network": {
      return change(model, put, failed("network"));
    }

    case "server":
    case "succeed":
    case "bucket": {
      return replied(model, direct, put, step.command);
    }

    default: {
      return absurd(step.command);
    }
  }
};

interface Harness {
  readonly uploader: Uploader<Json, JsonMeta>;
  readonly server: Server;
  readonly perform: (via: Via, action: () => void) => Effect.Effect<void>;
  readonly upload: () => void;
}

type ServerEvent = Extract<
  Command,
  {
    readonly kind:
      | "configured"
      | "elapse"
      | "authorize"
      | "transformed"
      | "network"
      | "server"
      | "succeed"
      | "bucket";
  }
>;

const answerPending = (
  server: Server,
  command: Extract<Command, { readonly kind: "server" | "succeed" | "bucket" }>,
  put: Pending
): Effect.Effect<unknown> => {
  const atBucketPut = server.direct && put.stage === "put";

  switch (command.kind) {
    case "server": {
      return Deferred.succeed(
        put.done,
        reply(
          command.status,
          atBucketPut
            ? null
            : {
                code: command.status === 503 ? "server" : "invalid_type",
                message: `The server answered ${command.status}.`,
                retryable: command.status === 503,
              }
        )
      );
    }

    case "succeed": {
      return server.accept(put, 200);
    }

    case "bucket": {
      if (!atBucketPut) {
        return Effect.void;
      }

      return command.status === 412
        ? server.accept(put, 412)
        : Deferred.succeed(put.done, reply(command.status, null));
    }

    default: {
      return absurd(command);
    }
  }
};

const answer = (
  server: Server,
  command: ServerEvent,
  { get, post, preparing, put }: Step
): Effect.Effect<unknown> => {
  switch (command.kind) {
    case "configured": {
      return get === undefined
        ? Effect.void
        : Deferred.succeed(get, reply(200, config));
    }

    case "elapse": {
      return elapse;
    }

    case "authorize": {
      return post === undefined
        ? Effect.void
        : Deferred.succeed(post.done, grantsFor(post.names, server.direct));
    }

    case "transformed": {
      return Effect.sync(() => {
        preparing?.release();
      });
    }

    case "network": {
      return put === undefined
        ? Effect.void
        : Deferred.fail(put.done, networkFailure);
    }

    case "server":
    case "succeed":
    case "bucket": {
      return put === undefined
        ? Effect.void
        : answerPending(server, command, put);
    }

    default: {
      return absurd(command);
    }
  }
};

const drive = (
  { perform, server, upload, uploader }: Harness,
  step: Step
): Effect.Effect<unknown> => {
  const { added: files, command, target } = step;
  const id = uploader.getSnapshot().files[target]?.id ?? "";

  switch (command.kind) {
    case "add": {
      return Effect.sync(() => {
        uploader.add(files.map(({ kind, name }) => fileOf(kind, name)));
      });
    }

    case "upload": {
      return perform(command.via, upload);
    }

    case "reset": {
      return perform(command.via, () => {
        uploader.reset();
      });
    }

    case "cancel": {
      return perform(command.via, () => {
        uploader.cancel(id);
      });
    }

    case "cancelAll": {
      return perform(command.via, () => {
        uploader.cancel();
      });
    }

    case "remove": {
      return perform(command.via, () => {
        uploader.remove(id);
      });
    }

    case "retry": {
      return perform(command.via, () => {
        uploader.retry(id);
      });
    }

    case "dismiss": {
      return perform(command.via, () => {
        const { rejections } = uploader.getSnapshot();

        uploader.dismissRejection(
          rejections[command.pick % Math.max(1, rejections.length)]?.id ?? ""
        );
      });
    }

    case "dismissAll": {
      return perform(command.via, () => {
        uploader.dismissRejection();
      });
    }

    case "configured":
    case "elapse":
    case "authorize":
    case "transformed":
    case "network":
    case "server":
    case "succeed":
    case "bucket": {
      return answer(server, command, step);
    }

    default: {
      return absurd(command);
    }
  }
};

const picked = <A>(list: readonly A[], pick: number) =>
  list[pick % Math.max(1, list.length)];

const runSequence = (sequence: Sequence) =>
  Effect.gen(function* runCommands() {
    const { commands, direct, held, transform } = sequence;
    const server = fakeServer(held, direct);

    const uploader = yield* openUploader({
      attempts,
      autoUpload: false,
      concurrency,
      ids: Ref.makeUnsafe(0),
      input: constUndefined,
      messages: defaultMessages,
      metaOf: () => ({}),
      strategy: puppyStrategy({
        attempts,
        cache: Ref.makeUnsafe(Option.none()),
        config: undefined,
        headers: undefined,
        route: "gallery",
        transport: server.port,
        url: endpoint,
      }),
      transforms: transform ? [server.transform] : [],
    });

    let armed: (() => void) | null = null;
    let touches = 0;
    let unsettled = 0;
    const uploads: ReturnType<typeof uploader.upload>[] = [];

    const watch = (upload: ReturnType<typeof uploader.upload>) =>
      Effect.forkChild(
        Effect.tryPromise(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands upload()'s Promise to Effect
          () => upload
        ).pipe(
          Effect.ignore,
          Effect.ensuring(
            Effect.sync(() => {
              unsettled -= 1;
            })
          )
        )
      );

    uploader.subscribe(() => {
      const action = armed;

      armed = null;
      action?.();
    });

    let seen = uploader.getSnapshot();

    uploader.subscribe((snapshot) => {
      seen = snapshot;
    });

    const harness: Harness = {
      perform: (via, action) =>
        Effect.gen(function* performCommand() {
          const id = uploader.getSnapshot().files[0]?.id;

          if (via === "listener" && id !== undefined) {
            armed = action;
            touches += 1;
            uploader.setMeta(id, { touch: touches });
          } else {
            action();
          }

          if (armed !== null) {
            armed = null;
            action();
          }

          for (const upload of uploads.splice(0)) {
            yield* watch(upload);
          }
        }),
      server,
      upload: () => {
        unsettled += 1;
        uploads.push(uploader.upload());
      },
      uploader,
    };

    let model: Model = {
      batches: [],
      config: !held,
      files: [],
      groups: [],
      pending: [],
      rejections: [],
      waiting: false,
    };

    let named = 0;

    yield* settle;

    for (const command of commands) {
      const pick = "pick" in command ? command.pick : 0;
      const first = named;

      const step: Step = {
        added:
          command.kind === "add"
            ? command.files.map((kind, index) => ({
                kind,
                name: `f${first + index + 1}.png`,
              }))
            : [],
        command,
        get: server.gets[0],
        post: picked(server.posts, pick),
        preparing: picked(server.preparing, pick),
        put: picked(server.pending, pick),
        target: pick % Math.max(1, model.files.length),
      };

      named += step.added.length;

      yield* drive(harness, step);
      model = finish(nextModel(model, step, sequence));
      yield* settle;

      const label = JSON.stringify(command);

      expect(view(uploader.getSnapshot()), label).toStrictEqual(
        expected(model)
      );
      expect(
        server.pending.map(({ name, stage }) => `${name} ${stage}`).toSorted(),
        `${label}: one PUT or complete in flight per uploading file outside its backoff, at the file's stage`
      ).toStrictEqual(
        model.files
          .filter((file) => file.status === "uploading" && !file.backoff)
          .map((file) => `${file.name} ${file.stage}`)
          .toSorted()
      );
      expect(
        server.violations,
        `${label}: every bucket PUT carried exactly the presigned headers without the token, and every complete followed an accepted PUT`
      ).toStrictEqual([]);
      expect(
        server.posts.map(({ names }) => names.join(",")).toSorted(),
        `${label}: one POST in flight per batch with a file still authorizing`
      ).toStrictEqual(authorizing(model));
      expect(
        server.preparing.map(({ name }) => name).toSorted(),
        `${label}: one transform running per add with a file still preparing`
      ).toStrictEqual(transforming(model));
      expect(
        server.gets.length,
        `${label}: one config GET in flight until it is answered`
      ).toBe(model.config ? 0 : 1);
      expect(
        seen,
        `${label}: every listener saw the latest snapshot last`
      ).toBe(uploader.getSnapshot());
      expect(
        statusOf(model.files) === "busy" || model.waiting ? 0 : unsettled,
        `${label}: upload() settles once nothing is busy and no add waits for the config`
      ).toBe(0);
    }

    uploader.destroy();
  });

const pick = fc.nat({ max: 7 });

const via = fc.constantFrom<Via>("direct", "listener");

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    arbitrary: fc.record({
      files: fc.array(fc.constantFrom<Kind>("ok", "ok", "ok", "type", "size"), {
        maxLength: 3,
        minLength: 1,
      }),
      kind: fc.constant("add" as const),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("upload" as const), via }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "reset" as const,
        "cancelAll" as const,
        "dismissAll" as const
      ),
      via,
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom("configured" as const, "elapse" as const),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "cancel" as const,
        "retry" as const,
        "remove" as const,
        "dismiss" as const
      ),
      pick,
      via,
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom("authorize" as const, "transformed" as const),
      pick,
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("network" as const), pick }),
    weight: 4,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("succeed" as const), pick }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("server" as const),
      pick,
      status: fc.constantFrom<503 | 415>(503, 415),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("bucket" as const),
      pick,
      status: fc.constantFrom<412 | 403 | 413>(412, 403, 413),
    }),
    weight: 2,
  }
);

const uploading: readonly Command[] = [
  { files: ["ok", "ok", "ok"], kind: "add" },
  { kind: "upload", via: "direct" },
  { kind: "authorize", pick: 0 },
];

const examples: (readonly [Sequence])[] = [
  [
    {
      commands: [
        { files: ["ok", "type", "size"], kind: "add" },
        { files: ["type", "size"], kind: "add" },
        { kind: "dismiss", pick: 0, via: "direct" },
        { files: ["size", "type", "size"], kind: "add" },
        { kind: "dismiss", pick: 1, via: "listener" },
        { kind: "dismissAll", via: "listener" },
      ],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "retry", pick: 0, via: "direct" },
      ],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 1, status: 415 }],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 0, status: 503 }],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "cancel", pick: 0, via: "direct" },
      ],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "cancel", pick: 1, via: "direct" },
        { kind: "transformed", pick: 0 },
      ],
      direct: false,
      held: false,
      transform: true,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "cancel", pick: 0, via: "listener" }],
      direct: false,
      held: false,
      transform: false,
    },
  ],
  ...(
    [
      { kind: "cancel", pick: 0, via: "direct" },
      { kind: "remove", pick: 0, via: "listener" },
      { kind: "reset", via: "direct" },
      { kind: "cancelAll", via: "listener" },
    ] as const
  ).map((clear): readonly [Sequence] => [
    {
      commands: [
        ...uploading,
        { kind: "server", pick: 0, status: 503 },
        clear,
        { kind: "elapse" },
      ],
      direct: false,
      held: false,
      transform: false,
    },
  ]),
  ...(["cancelAll", "reset"] as const).map((kind): readonly [Sequence] => [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind, via: "direct" },
        { kind: "configured" },
        { kind: "authorize", pick: 0 },
      ],
      direct: false,
      held: true,
      transform: false,
    },
  ]),
  [
    {
      commands: [
        { files: ["ok", "size"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "authorize", pick: 0 },
        { kind: "server", pick: 0, status: 415 },
        { kind: "retry", pick: 0, via: "direct" },
        { kind: "authorize", pick: 0 },
      ],
      direct: false,
      held: false,
      transform: false,
    },
  ],
];

const directExamples: (readonly [Sequence])[] = [
  [
    {
      commands: [
        ...uploading,
        { kind: "bucket", pick: 0, status: 412 },
        { kind: "succeed", pick: 1 },
        { kind: "succeed", pick: 0 },
        { kind: "succeed", pick: 0 },
      ],
      direct: true,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "succeed", pick: 0 },
        { kind: "network", pick: 1 },
        { kind: "elapse" },
        { kind: "succeed", pick: 1 },
      ],
      direct: true,
      held: false,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "bucket", pick: 0, status: 403 },
        { kind: "bucket", pick: 0, status: 413 },
        { kind: "server", pick: 0, status: 415 },
        { kind: "retry", pick: 0, via: "direct" },
        { kind: "authorize", pick: 0 },
      ],
      direct: true,
      held: false,
      transform: false,
    },
  ],
];

interface Job {
  readonly sequence: Sequence;
  readonly settle: (failure: string | null) => void;
}

// oxlint-disable promise/avoid-new -- fast-check awaits each property run, and the queue worker settles the Promise from the test fiber
const enqueue =
  (jobs: Queue.Queue<Job>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- fast-check awaits each property run, and the queue worker settles it from the test fiber
  (sequence: Sequence): Promise<void> =>
    // @effect-diagnostics-next-line newPromise:off -- fast-check awaits each property run, and the queue worker settles it from the test fiber under TestClock
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(jobs, {
        sequence,
        settle: (failure) => {
          if (failure === null) {
            resolve();
          } else {
            reject(new Error(failure));
          }
        },
      });
    });
// oxlint-enable promise/avoid-new

const property = (jobs: Queue.Queue<Job>) =>
  Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands fast-check's Promise to Effect
    () =>
      fc.assert(
        fc.asyncProperty(
          fc.record({
            commands: fc.array(command, {
              maxLength: 24,
              minLength: 1,
              size: "max",
            }),
            direct: fc.boolean(),
            held: fc.boolean(),
            transform: fc.boolean(),
          }),
          enqueue(jobs)
        ),
        { examples: [...examples, ...directExamples], numRuns: 4000 }
      )
  );

describe("generated uploader model", () => {
  it.effect(
    "matches the pure model when commands land at quiet points, while the config loads, while a transform runs, while a batch authorizes, while a PUT or complete waits out its backoff, through handler and direct targets, and from inside a listener",
    () =>
      Effect.gen(function* generated() {
        const jobs = yield* Queue.unbounded<Job>();

        yield* Queue.take(jobs).pipe(
          Effect.flatMap((job) =>
            runSequence(job.sequence).pipe(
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

        yield* property(jobs);
      }),
    120_000
  );
});
