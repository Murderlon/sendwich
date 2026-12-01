import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { absurd } from "effect/Function";
import * as fc from "fast-check";
import { httpUpload } from "sendwich/client";
import type { Transform } from "sendwich/client";

import type { Sent } from "./fixtures.js";
import {
  advance,
  endpoint,
  fakeTime,
  gate,
  modelCheck,
  png,
  receiver,
} from "./fixtures.js";

type Kind = "ok" | "type" | "size";

type Via = "direct" | "listener";

type Command =
  | { readonly kind: "add"; readonly files: readonly Kind[] }
  | { readonly kind: "add"; readonly again: number }
  | { readonly kind: "addSaved"; readonly ids: readonly number[] }
  | {
      readonly kind:
        | "upload"
        | "reset"
        | "cancelAll"
        | "retryAll"
        | "pauseAll"
        | "resumeAll"
        | "dismissAll";
      readonly via: Via;
    }
  | { readonly kind: "elapse" }
  | {
      readonly kind:
        | "cancel"
        | "retry"
        | "pause"
        | "resume"
        | "remove"
        | "dismiss";
      readonly pick: number;
      readonly via: Via;
    }
  | {
      readonly kind: "transformed" | "network" | "succeed";
      readonly pick: number;
    }
  | { readonly kind: "decide"; readonly pick: number; readonly keep: boolean }
  | {
      readonly kind: "server";
      readonly pick: number;
      readonly status: 503 | 415;
    };

interface Sequence {
  readonly transform: boolean;
  readonly hooks: boolean;
  readonly maxFiles: 1 | 4;
  readonly commands: readonly Command[];
}

interface Touch {
  readonly touch?: number;
}

const concurrency = 2;

const attempts = 3;

const savedSize = 5000;

const savedName = (id: number) => `saved-${id}.png`;

const savedOf = (id: number) => ({
  id: `saved-${id}`,
  meta: {},
  name: savedName(id),
  preview: null,
  relativePath: null,
  result: { name: savedName(id) },
  size: savedSize,
  status: "complete" as const,
  type: "image/png",
});

const handleOf = (maxFiles: number) =>
  httpUpload<unknown, Touch>({
    accept: ["image/png"],
    maxFiles,
    maxSize: 1000,
    url: endpoint,
  });

type Uploader = ReturnType<ReturnType<typeof handleOf>["uploader"]>;

type Snapshot = ReturnType<Uploader["getSnapshot"]>;

type Status = Snapshot["files"][number]["status"];

interface Added {
  readonly name: string;
  readonly as: string;
  readonly kind: Kind;
  readonly file: File;
}

interface ModelFile {
  readonly name: string;
  readonly picked: string;
  readonly kind: Kind | "saved";
  readonly status: Status;
  readonly tries: number;
  readonly code: string | null;
  readonly due: number;
  readonly failure: number;
  readonly transformed: boolean;
  readonly retrying: boolean;
  readonly held: boolean;
}

interface OpenHook {
  readonly add: number;
  readonly name: string;
}

interface PendingAdd {
  readonly add: number;
  readonly files: readonly Added[];
  readonly duplicates: readonly string[];
  readonly dropped: readonly string[];
}

interface Model {
  readonly files: readonly ModelFile[];
  readonly rejections: readonly {
    readonly name: string;
    readonly reason: string;
  }[];
  readonly groups: readonly (readonly string[])[];
  readonly waiting: boolean;
  readonly now: number;
  readonly failures: number;
  readonly adds: number;
  readonly calls: number;
  readonly open: readonly OpenHook[];
  readonly pending: readonly PendingAdd[];
}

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

interface Preparing {
  readonly name: string;
  readonly release: () => void;
}

interface Deciding {
  readonly name: string;
  readonly decide: (keep: boolean) => void;
}

const without = <A>(list: A[], entry: A) => {
  const index = list.indexOf(entry);

  if (index !== -1) {
    list.splice(index, 1);
  }
};

const heldTransform =
  (preparing: Preparing[]): Transform =>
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

const openDialog = (deciding: Deciding[]) => {
  let calls = 0;

  return (file: File, { signal }: { readonly signal: AbortSignal }) => {
    const dialog = gate<File | false>();

    const chosen = new File([file], `d${calls}-${file.name}`, {
      type: file.type,
    });

    calls += 1;

    const entry: Deciding = {
      decide: (keep) => {
        without(deciding, entry);
        dialog.open(keep ? chosen : false);
      },
      name: file.name,
    };

    deciding.push(entry);
    signal.addEventListener(
      "abort",
      () => {
        without(deciding, entry);
      },
      { once: true }
    );

    return dialog.promise;
  };
};

const settle = Effect.repeat(Effect.yieldNow, { times: 60 });

const statusOf = ({ files, pending, waiting }: Model) => {
  const live = files.filter(({ status }) => status !== "canceled");

  if (
    live.some(
      ({ retrying, status }) =>
        status === "queued" ||
        status === "uploading" ||
        ((status === "preparing" || status === "idle") && waiting) ||
        (status === "preparing" && retrying)
    )
  ) {
    return "uploading";
  }

  const statuses = live.map(({ status }) => status);

  if (statuses.includes("paused")) {
    return "paused";
  }

  if (
    statuses.length === 0 ||
    pending.length > 0 ||
    statuses.includes("idle") ||
    statuses.includes("preparing")
  ) {
    return "idle";
  }

  return statuses.includes("failed") ? "error" : "success";
};

const pump = (files: readonly ModelFile[]): readonly ModelFile[] => {
  let free =
    concurrency - files.filter((file) => file.status === "uploading").length;

  return files.map((file) => {
    if (file.status !== "queued" || file.due > 0 || free === 0) {
      return file;
    }

    free -= 1;

    return { ...file, held: true, status: "uploading", tries: file.tries + 1 };
  });
};

const elapsed = (model: Model, millis: number): Model => {
  const end = model.now + millis;

  const wakes = model.files
    .filter(({ due, status }) => status === "queued" && due > 0 && due <= end)
    .toSorted(
      (left, right) => left.due - right.due || left.failure - right.failure
    );

  let { files } = model;

  for (const { name } of wakes) {
    files = pump(
      files.map((file) => (file.name === name ? { ...file, due: 0 } : file))
    );
  }

  return { ...model, files, now: end };
};

const startBatch = (model: Model, names: ReadonlySet<string>): Model => ({
  ...model,
  files: model.files.map((file) =>
    names.has(file.name)
      ? {
          ...file,
          code: null,
          due: 0,
          held: file.status === "paused" && file.held,
          status: "queued",
          tries: 0,
        }
      : file
  ),
});

const uploadable = (model: Model) =>
  new Set(
    model.files.flatMap((file) =>
      file.status === "idle" || file.status === "failed" ? [file.name] : []
    )
  );

const unpassed = (model: Model, group: readonly string[]) => {
  const at = group.findIndex((name) =>
    model.files.some(
      (file) => file.name === name && file.status === "preparing"
    )
  );

  return at === -1 ? [] : group.slice(at);
};

const finish = (model: Model): Model => {
  const started =
    model.waiting &&
    model.pending.length === 0 &&
    !model.files.some((file) => file.status === "preparing")
      ? { ...startBatch(model, uploadable(model)), waiting: false }
      : model;

  return {
    ...started,
    files: pump(started.files),
    groups: started.groups
      .map((group) => unpassed(started, group))
      .filter((group) => group.length > 0),
  };
};

const change = (
  model: Model,
  name: string | undefined,
  to: (file: ModelFile) => ModelFile
): Model => ({
  ...model,
  files: model.files.map((file) => (file.name === name ? to(file) : file)),
});

const retryable = (code: string | null) => code !== "invalid_type";

const codeOf = (status: 503 | 415) =>
  status === 503 ? "server" : "invalid_type";

const failed = (
  model: Model,
  name: string | undefined,
  code: string
): Model => ({
  ...change(model, name, (file) =>
    file.tries < attempts && retryable(code)
      ? {
          ...file,
          due: model.now + 1000 * 2 ** (file.tries - 1),
          failure: model.failures,
          status: "queued",
        }
      : { ...file, code, status: "failed" }
  ),
  failures: model.failures + 1,
});

const listedIn = (model: Model, maxFiles: 1 | 4) =>
  new Set(
    maxFiles === 1
      ? []
      : model.files.flatMap((file) =>
          file.status === "canceled" ? [] : [file.picked]
        )
  );

const restricted = ({ kind }: Added, transform: boolean) =>
  kind === "ok" || (transform && kind === "size") ? null : kind;

const added = (
  model: Model,
  files: readonly Added[],
  { maxFiles, transform }: Sequence
): Model => {
  const listed = listedIn(model, maxFiles);

  const refusal = (file: Added) =>
    listed.has(file.name) ? "duplicate" : restricted(file, transform);

  const passed = files.filter((file) => refusal(file) === null);

  const accepted = passed.slice(
    0,
    maxFiles === 1 ? 1 : Math.max(0, maxFiles - model.files.length)
  );

  const replace = maxFiles === 1 && accepted.length > 0;

  return {
    ...model,
    files: [
      ...(replace ? [] : model.files),
      ...accepted.map(({ as, kind, name }) => ({
        code: null,
        due: 0,
        failure: 0,
        held: false,
        kind,
        name: as,
        picked: name,
        retrying: false,
        status: transform ? ("preparing" as const) : ("idle" as const),
        transformed: !transform,
        tries: 0,
      })),
    ],
    groups: transform
      ? [...model.groups, accepted.map(({ as }) => as)]
      : model.groups,
    rejections: [
      ...files.flatMap((file) =>
        refusal(file) === "duplicate"
          ? [{ name: file.name, reason: "duplicate" }]
          : []
      ),
      ...files.flatMap((file) => {
        const reason = refusal(file);

        return reason === null || reason === "duplicate"
          ? []
          : [{ name: file.as, reason }];
      }),
      ...passed
        .slice(accepted.length)
        .map(({ as }) => ({ name: as, reason: "count" })),
    ],
  };
};

const adding = (
  model: Model,
  files: readonly Added[],
  sequence: Sequence
): Model => {
  const add = model.adds;
  const counted = { ...model, adds: add + 1 };
  const listed = listedIn(model, sequence.maxFiles);

  const fresh = files.flatMap((file, index) =>
    listed.has(file.name)
      ? []
      : [{ ...file, as: `d${model.calls + index}-${file.name}` }]
  );

  if (!sequence.hooks || fresh.length === 0) {
    return added(counted, files, sequence);
  }

  return {
    ...counted,
    calls: model.calls + fresh.length,
    open: [...model.open, ...fresh.map(({ name }) => ({ add, name }))],
    pending: [
      ...model.pending,
      {
        add,
        dropped: [],
        duplicates: files.flatMap(({ name }) =>
          listed.has(name) ? [name] : []
        ),
        files: fresh,
      },
    ],
  };
};

const listedAdd = (
  model: Model,
  add: PendingAdd,
  sequence: Sequence
): Model => {
  const kept = add.files.filter(({ name }) => !add.dropped.includes(name));
  const next = added(model, kept, sequence);

  const superseded = new Set(
    sequence.maxFiles === 1 &&
      kept.some((file) => restricted(file, sequence.transform) === null)
      ? model.pending.flatMap((entry) =>
          entry.add < add.add ? [entry.add] : []
        )
      : []
  );

  return {
    ...next,
    open: next.open.filter((hook) => !superseded.has(hook.add)),
    pending: next.pending.filter((entry) => !superseded.has(entry.add)),
    rejections: [
      ...add.duplicates.map((name) => ({ name, reason: "duplicate" })),
      ...next.rejections,
    ],
  };
};

const decided = (
  model: Model,
  hook: OpenHook | undefined,
  keep: boolean,
  sequence: Sequence
): Model => {
  if (hook === undefined) {
    return model;
  }

  const open = model.open.filter((entry) => entry !== hook);

  const pending = model.pending.map((entry) =>
    entry.add === hook.add && !keep
      ? { ...entry, dropped: [...entry.dropped, hook.name] }
      : entry
  );

  const add = pending.find((entry) => entry.add === hook.add);

  if (add === undefined || open.some((entry) => entry.add === hook.add)) {
    return { ...model, open, pending };
  }

  return listedAdd(
    { ...model, open, pending: pending.filter((entry) => entry !== add) },
    add,
    sequence
  );
};

interface Picking {
  readonly first: number;
  readonly maxFiles: 1 | 4;
  readonly model: Model;
  readonly picks: ReadonlyMap<string, Added>;
}

const addedBy = (
  command: Extract<Command, { kind: "add" }>,
  { first, maxFiles, model, picks }: Picking
): readonly Added[] => {
  if ("files" in command) {
    return command.files.map((kind, index) => {
      const name = `f${first + index + 1}.png`;

      return { as: name, file: fileOf(kind, name), kind, name };
    });
  }

  const open = [
    ...model.files.flatMap((file) =>
      maxFiles === 1 || file.status !== "canceled" ? [file.picked] : []
    ),
    ...model.pending.flatMap(({ files }) => files.map(({ name }) => name)),
  ];

  const listed = open[command.again % Math.max(1, open.length)];
  const again = listed === undefined ? undefined : picks.get(listed);

  return again === undefined ? [] : [again];
};

const restored = (
  model: Model,
  ids: readonly number[],
  { maxFiles }: Sequence
): Model => {
  const known = new Set(model.files.map(({ name }) => name));
  const fresh: string[] = [];

  for (const name of ids.map(savedName)) {
    if (!known.has(name)) {
      known.add(name);
      fresh.push(name);
    }
  }

  if (fresh.length === 0) {
    return model;
  }

  return {
    ...model,
    files: [
      ...(maxFiles === 1 ? [] : model.files),
      ...(maxFiles === 1 ? fresh.slice(-1) : fresh).map((name): ModelFile => ({
        code: null,
        due: 0,
        failure: 0,
        held: false,
        kind: "saved",
        name,
        picked: name,
        retrying: false,
        status: "complete",
        transformed: true,
        tries: 0,
      })),
    ],
    open: maxFiles === 1 ? [] : model.open,
    pending: maxFiles === 1 ? [] : model.pending,
    rejections: [],
  };
};

const counted: ReadonlySet<Status> = new Set([
  "queued",
  "uploading",
  "paused",
  "complete",
]);

const progressTotal = (model: Model) =>
  model.files.filter(
    (file) => file.kind !== "saved" && counted.has(file.status)
  ).length * png.length;

const transformed = (model: Model, preparing: Preparing | undefined): Model => {
  const target = model.files.find(
    (file) => file.name === preparing?.name && file.status === "preparing"
  );

  if (target === undefined) {
    return model;
  }

  return target.kind === "ok"
    ? change(model, target.name, (file) => ({
        ...file,
        held: false,
        retrying: false,
        status: file.retrying ? "queued" : "idle",
        transformed: true,
      }))
    : {
        ...model,
        files: model.files.filter((file) => file !== target),
        rejections: [
          ...model.rejections,
          { name: target.name, reason: target.kind },
        ],
      };
};

const view = (snapshot: Snapshot) => ({
  failed: snapshot.failed.map(({ name }) => name),
  files: snapshot.files.map((file) => ({
    attempts: file.status === "failed" ? file.attempts : null,
    code: file.status === "failed" ? file.error.code : null,
    editable: file.editable,
    name: file.name,
    status: file.status,
  })),
  rejections: snapshot.rejections.map((rejection) => ({
    name: rejection.file.name,
    reason: rejection.reason,
  })),
  resumable: snapshot.resumable,
  status: snapshot.status,
});

const shown = ({ held, status }: ModelFile): Status =>
  status === "queued" && held ? "uploading" : status;

const expected = (model: Model) => ({
  failed: model.files.flatMap((file) =>
    file.status === "failed" ? [file.name] : []
  ),
  files: model.files.map((file) => ({
    attempts: file.status === "failed" ? file.tries : null,
    code: file.status === "failed" ? file.code : null,
    editable: shown(file) !== "queued" && shown(file) !== "uploading",
    name: file.name,
    status: shown(file),
  })),
  rejections: model.rejections,
  resumable: false,
  status: statusOf(model),
});

const transforming = (model: Model) =>
  [...new Set(model.groups.flatMap((group) => group.slice(0, 1)))].toSorted();

interface Step {
  readonly command: Command;
  readonly target: number;
  readonly added: readonly Added[];
  readonly request: Sent | undefined;
  readonly preparing: Preparing | undefined;
  readonly deciding: Deciding | undefined;
  readonly opened: OpenHook | undefined;
}

const uploaded = (model: Model): Model =>
  model.pending.length > 0 ||
  model.files.some((file) => file.status === "preparing")
    ? { ...model, waiting: true }
    : startBatch(model, uploadable(model));

const underway = (
  { waiting }: Model,
  { status }: ModelFile,
  statuses: ReadonlySet<Status>
) => statuses.has(status) || (status === "idle" && waiting);

const stoppable: ReadonlySet<Status> = new Set([
  "preparing",
  "queued",
  "uploading",
  "paused",
]);

const stopped =
  (model: Model) =>
  (file: ModelFile): ModelFile =>
    underway(model, file, stoppable)
      ? { ...file, retrying: false, status: "canceled" }
      : file;

const retried = (model: Model, target: ModelFile | undefined): Model => {
  if (target === undefined) {
    return model;
  }

  if (
    target.status === "failed" ||
    (target.status === "canceled" && target.transformed)
  ) {
    return startBatch(model, new Set([target.name]));
  }

  return target.status === "canceled"
    ? {
        ...change(model, target.name, (file) => ({
          ...file,
          retrying: true,
          status: "preparing",
        })),
        groups: [...model.groups, [target.name]],
      }
    : model;
};

const pausable: ReadonlySet<Status> = new Set(["queued", "uploading"]);

const paused =
  (model: Model) =>
  (file: ModelFile): ModelFile =>
    underway(model, file, pausable)
      ? {
          ...file,
          due: 0,
          retrying: false,
          status: "paused",
          tries: 0,
        }
      : file;

const resumed = (model: Model, files: readonly (ModelFile | undefined)[]) =>
  startBatch(
    model,
    new Set(
      files.flatMap((file) => (file?.status === "paused" ? [file.name] : []))
    )
  );

const retriedAll = (model: Model): Model => {
  let next = model;

  for (const file of model.files) {
    if (file.status === "failed" && retryable(file.code)) {
      next = retried(next, file);
    }
  }

  return next;
};

type Event = Extract<
  Command,
  {
    readonly kind:
      | "elapse"
      | "transformed"
      | "decide"
      | "network"
      | "server"
      | "succeed";
  }
>;

const eventKinds: ReadonlySet<Command["kind"]> = new Set([
  "elapse",
  "transformed",
  "decide",
  "network",
  "server",
  "succeed",
]);

const isEvent = (command: Command): command is Event =>
  eventKinds.has(command.kind);

const happened = (
  model: Model,
  event: Event,
  step: Step,
  sequence: Sequence
): Model => {
  const sending = step.request?.name;

  switch (event.kind) {
    case "elapse": {
      return elapsed(model, 5000);
    }

    case "transformed": {
      return transformed(model, step.preparing);
    }

    case "decide": {
      return decided(model, step.opened, event.keep, sequence);
    }

    case "network": {
      return failed(model, sending, "network");
    }

    case "server": {
      return failed(model, sending, codeOf(event.status));
    }

    case "succeed": {
      return change(model, sending, (file) => ({
        ...file,
        status: "complete",
      }));
    }

    default: {
      return absurd(event);
    }
  }
};

const nextModel = (model: Model, step: Step, sequence: Sequence): Model => {
  const target = model.files[step.target];

  if (isEvent(step.command)) {
    return happened(model, step.command, step, sequence);
  }

  switch (step.command.kind) {
    case "add": {
      return adding(model, step.added, sequence);
    }

    case "addSaved": {
      return restored(model, step.command.ids, sequence);
    }

    case "upload": {
      return uploaded(model);
    }

    case "reset": {
      return { ...model, files: [], rejections: [] };
    }

    case "cancel": {
      return change(model, target?.name, stopped(model));
    }

    case "cancelAll": {
      return { ...model, files: model.files.map(stopped(model)) };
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

    case "retryAll": {
      return retriedAll(model);
    }

    case "pause": {
      return change(model, target?.name, paused(model));
    }

    case "pauseAll": {
      return { ...model, files: model.files.map(paused(model)) };
    }

    case "resume": {
      return resumed(model, [target]);
    }

    case "resumeAll": {
      return resumed(model, model.files);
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

    default: {
      return absurd(step.command);
    }
  }
};

const answer = (
  command: Event,
  { deciding, preparing, request }: Step
): Effect.Effect<unknown> => {
  switch (command.kind) {
    case "elapse": {
      return advance(5000).pipe(Effect.andThen(settle));
    }

    case "transformed": {
      return Effect.sync(() => {
        preparing?.release();
      });
    }

    case "decide": {
      return Effect.sync(() => {
        deciding?.decide(command.keep);
      });
    }

    case "network": {
      return Effect.sync(() => {
        request?.drop();
      });
    }

    case "succeed": {
      return Effect.sync(() => {
        request?.respond(200, { name: request.name });
      });
    }

    case "server": {
      return Effect.sync(() => {
        request?.respond(command.status, {
          message: `The endpoint answered ${command.status}.`,
        });
      });
    }

    default: {
      return absurd(command);
    }
  }
};

interface Harness {
  readonly uploader: Uploader;
  readonly perform: (via: Via, action: () => void) => Effect.Effect<void>;
  readonly upload: () => void;
}

const drive = (
  { perform, upload, uploader }: Harness,
  step: Step
): Effect.Effect<unknown> => {
  const { added: files, command, target } = step;
  const id = uploader.getSnapshot().files[target]?.id ?? "";

  if (isEvent(command)) {
    return answer(command, step);
  }

  switch (command.kind) {
    case "add": {
      return Effect.sync(() => {
        uploader.add(files.map(({ file }) => file));
      });
    }

    case "addSaved": {
      return Effect.sync(() => {
        uploader.add(command.ids.map(savedOf));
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

    case "retryAll": {
      return perform(command.via, () => {
        uploader.retry();
      });
    }

    case "pause": {
      return perform(command.via, () => {
        uploader.pause(id);
      });
    }

    case "pauseAll": {
      return perform(command.via, () => {
        uploader.pause();
      });
    }

    case "resume": {
      return perform(command.via, () => {
        uploader.resume(id);
      });
    }

    case "resumeAll": {
      return perform(command.via, () => {
        uploader.resume();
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

    default: {
      return absurd(command);
    }
  }
};

const picked = <A>(list: readonly A[], pick: number) =>
  list[pick % Math.max(1, list.length)];

const runSequence = (sequence: Sequence) =>
  Effect.gen(function* runCommands() {
    const { commands, hooks, maxFiles, transform } = sequence;
    const backend = receiver(() => "hold");
    const preparing: Preparing[] = [];
    const deciding: Deciding[] = [];

    const uploader = handleOf(maxFiles).uploader({
      concurrency,
      onBeforeAdd: hooks ? openDialog(deciding) : (file) => file,
      retry: { attempts },
      transform: transform ? [heldTransform(preparing)] : [],
    });

    let armed: (() => void) | null = null;
    let touches = 0;
    let unsettled = 0;
    const uploads: ReturnType<typeof uploader.upload>[] = [];

    const watch = (upload: ReturnType<typeof uploader.upload>) =>
      Effect.forkChild(
        Effect.tryPromise(() => upload).pipe(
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
    let notified = 0;

    uploader.subscribe((snapshot) => {
      seen = snapshot;
      notified += 1;
    });

    const harness: Harness = {
      perform: (via, action) =>
        Effect.gen(function* performCommand() {
          const id = uploader
            .getSnapshot()
            .files.find(({ editable }) => editable)?.id;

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
      upload: () => {
        unsettled += 1;
        uploads.push(uploader.upload());
      },
      uploader,
    };

    let model: Model = {
      adds: 0,
      calls: 0,
      failures: 0,
      files: [],
      groups: [],
      now: 0,
      open: [],
      pending: [],
      rejections: [],
      waiting: false,
    };

    let named = 0;
    const picks = new Map<string, Added>();

    yield* settle;

    for (const command of commands) {
      const pick = "pick" in command ? command.pick : 0;
      const first = named;

      const step: Step = {
        added:
          command.kind === "add"
            ? addedBy(command, { first, maxFiles, model, picks })
            : [],
        command,
        deciding: picked(deciding, pick),
        opened: picked(model.open, pick),
        preparing: picked(preparing, pick),
        request: picked(backend.open(), pick),
        target: pick % Math.max(1, model.files.length),
      };

      named += step.added.length;

      for (const entry of step.added) {
        picks.set(entry.name, entry);
      }

      const quiet = notified;

      yield* drive(harness, step);

      const next = nextModel(model, step, sequence);
      const label = JSON.stringify(command);

      if (command.kind === "addSaved" && next === model) {
        expect(
          notified - quiet,
          `${label}: adding saved files the store holds notifies no listener`
        ).toBe(0);
      }

      model = finish(next);
      yield* settle;

      expect(view(uploader.getSnapshot()), label).toStrictEqual(
        expected(model)
      );
      expect(
        backend
          .open()
          .map(({ name }) => name)
          .toSorted(),
        `${label}: one request in flight per uploading file`
      ).toStrictEqual(
        model.files
          .filter((file) => file.status === "uploading")
          .map((file) => file.name)
          .toSorted()
      );
      expect(
        preparing.map(({ name }) => name).toSorted(),
        `${label}: one transform running per add with a file still preparing`
      ).toStrictEqual(transforming(model));
      expect(
        deciding.map(({ name }) => name),
        `${label}: one open onBeforeAdd per file of an add that is neither listed nor replaced by a later pick`
      ).toStrictEqual(model.open.map(({ name }) => name));
      expect(
        seen,
        `${label}: every listener saw the latest snapshot last`
      ).toBe(uploader.getSnapshot());
      expect(
        uploader.getSnapshot().progress.total,
        `${label}: saved files take no share of the progress total`
      ).toBe(progressTotal(model));
      expect(
        statusOf(model) === "uploading" ||
          statusOf(model) === "paused" ||
          model.waiting
          ? 0
          : unsettled,
        `${label}: upload() settles once nothing is uploading or paused`
      ).toBe(0);
    }

    uploader.destroy();
    yield* settle;

    expect(
      [
        unsettled,
        backend.open().length,
        deciding.length,
        uploader
          .getSnapshot()
          .files.filter(({ status }) =>
            ["idle", "preparing", "queued", "uploading", "paused"].includes(
              status
            )
          ),
        seen,
      ],
      "destroy settles every upload(), stops every request, aborts every open onBeforeAdd, cancels every open file, and tells listeners the end state"
    ).toStrictEqual([0, 0, 0, [], uploader.getSnapshot()]);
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
    arbitrary: fc.record({
      ids: fc.array(fc.integer({ max: 3, min: 1 }), {
        maxLength: 3,
        minLength: 1,
      }),
      kind: fc.constant("addSaved" as const),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({ again: pick, kind: fc.constant("add" as const) }),
    weight: 2,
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
        "retryAll" as const,
        "pauseAll" as const,
        "resumeAll" as const,
        "dismissAll" as const
      ),
      via,
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("elapse" as const) }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      kind: fc.constantFrom(
        "cancel" as const,
        "retry" as const,
        "pause" as const,
        "resume" as const,
        "remove" as const,
        "dismiss" as const
      ),
      pick,
      via,
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({ kind: fc.constant("transformed" as const), pick }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      keep: fc.boolean(),
      kind: fc.constant("decide" as const),
      pick,
    }),
    weight: 3,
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
  }
);

const uploading: readonly Command[] = [
  { files: ["ok", "ok", "ok"], kind: "add" },
  { kind: "upload", via: "direct" },
];

const examples: [Sequence][] = [
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "server", pick: 0, status: 415 },
        { again: 0, kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 1,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { again: 0, kind: "add" },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "network", pick: 0 },
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "succeed", pick: 0 },
        { kind: "network", pick: 1 },
        { kind: "cancel", pick: 1, via: "direct" },
        { kind: "elapse" },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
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
      hooks: false,
      maxFiles: 4,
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
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "server", pick: 0, status: 415 },
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 1 },
        { kind: "elapse" },
        { kind: "network", pick: 1 },
        { kind: "retryAll", via: "listener" },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 1, status: 415 }],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "server", pick: 0, status: 503 }],
      hooks: false,
      maxFiles: 4,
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
      hooks: false,
      maxFiles: 4,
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
      hooks: false,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [...uploading, { kind: "cancel", pick: 0, via: "listener" }],
      hooks: false,
      maxFiles: 4,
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
  ).map((clear): [Sequence] => [
    {
      commands: [
        ...uploading,
        { kind: "server", pick: 0, status: 503 },
        clear,
        { kind: "elapse" },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ]),
  [
    {
      commands: [
        { files: ["ok", "size"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "server", pick: 0, status: 415 },
        { kind: "retry", pick: 0, via: "direct" },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "upload", via: "listener" },
        { kind: "transformed", pick: 1 },
        { files: ["ok"], kind: "add" },
        { kind: "transformed", pick: 0 },
        { kind: "transformed", pick: 0 },
        { kind: "succeed", pick: 1 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "cancel", pick: 1, via: "direct" },
        { kind: "retry", pick: 1, via: "direct" },
        { kind: "transformed", pick: 1 },
        { kind: "transformed", pick: 0 },
        { kind: "upload", via: "listener" },
        { kind: "cancel", pick: 0, via: "listener" },
        { kind: "retry", pick: 0, via: "listener" },
        { kind: "succeed", pick: 0 },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { files: ["ok", "ok"], kind: "add" },
        { kind: "cancel", pick: 1, via: "direct" },
        { kind: "retry", pick: 1, via: "direct" },
        { kind: "transformed", pick: 0 },
        { kind: "transformed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "transformed", pick: 0 },
        { kind: "upload", via: "direct" },
        { kind: "succeed", pick: 0 },
        { files: ["type"], kind: "add" },
        { files: ["type", "ok", "size"], kind: "add" },
        { kind: "transformed", pick: 0 },
        { files: ["size"], kind: "add" },
        { kind: "transformed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 1,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "reset", via: "direct" },
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 1,
      transform: true,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "pause", pick: 0, via: "direct" },
        { kind: "resume", pick: 0, via: "listener" },
        { kind: "succeed", pick: 0 },
        { kind: "succeed", pick: 0 },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [
        ...uploading,
        { kind: "network", pick: 0 },
        { kind: "pause", pick: 0, via: "direct" },
        { kind: "elapse" },
        { kind: "upload", via: "direct" },
        { kind: "retryAll", via: "direct" },
        { kind: "pauseAll", via: "listener" },
        { kind: "resumeAll", via: "direct" },
        { kind: "cancel", pick: 1, via: "direct" },
      ],
      hooks: false,
      maxFiles: 4,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { keep: true, kind: "decide", pick: 1 },
        { kind: "succeed", pick: 0 },
      ],
      hooks: true,
      maxFiles: 1,
      transform: false,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { keep: true, kind: "decide", pick: 0 },
        { kind: "upload", via: "direct" },
        { kind: "cancel", pick: 0, via: "direct" },
        { again: 0, kind: "add" },
        { again: 0, kind: "add" },
        { keep: true, kind: "decide", pick: 1 },
        { keep: true, kind: "decide", pick: 0 },
        { files: ["ok", "size", "ok"], kind: "add" },
        { kind: "reset", via: "direct" },
        { keep: false, kind: "decide", pick: 1 },
        { keep: true, kind: "decide", pick: 0 },
        { keep: true, kind: "decide", pick: 0 },
      ],
      hooks: true,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { files: ["ok"], kind: "add" },
        { kind: "upload", via: "direct" },
        { kind: "transformed", pick: 0 },
        { kind: "network", pick: 0 },
        { files: ["ok"], kind: "add" },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "elapse" },
        { kind: "network", pick: 0 },
        { kind: "upload", via: "direct" },
        { kind: "succeed", pick: 0 },
      ],
      hooks: false,
      maxFiles: 4,
      transform: true,
    },
  ],
  [
    {
      commands: [
        { ids: [1], kind: "addSaved" },
        { files: ["size", "ok"], kind: "add" },
        { again: 2, kind: "add" },
        { keep: true, kind: "decide", pick: 0 },
        { keep: true, kind: "decide", pick: 7 },
        { keep: true, kind: "decide", pick: 0 },
      ],
      hooks: true,
      maxFiles: 4,
      transform: false,
    },
  ],
];

describe("generated uploader model", () => {
  it.live(
    "matches the pure model when commands land at quiet points, while a transform runs, while a file waits out its backoff or sits paused without its slot, and from inside a listener",
    () =>
      Effect.gen(function* generated() {
        yield* fakeTime;

        yield* modelCheck(
          fc.record({
            commands: fc.array(command, {
              maxLength: 24,
              minLength: 1,
              size: "max",
            }),
            hooks: fc.boolean(),
            maxFiles: fc.constantFrom<1 | 4>(1, 4, 4),
            transform: fc.boolean(),
          }),
          runSequence,
          { examples, numRuns: 4000 }
        );
      }),
    120_000
  );
});
