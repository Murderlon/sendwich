import type { Effect } from "effect";
import type { Json, ServerErrorCode } from "#protocol";

export type Actor = "R0" | "R1" | "R2" | "R3" | "V";
export type Transport = "handler" | "direct";
export type Bytes = "valid" | "wrongType" | "oversize" | "short";
export type CommitPoint = "object" | "verdict" | "hook" | "complete";

export type Command =
  | { readonly kind: "authorize"; readonly actor: Actor; readonly transport: Transport; readonly key: "fresh" | "reuse" }
  | { readonly kind: "handlerPut"; readonly actor: Actor; readonly bytes: Bytes }
  | { readonly kind: "complete"; readonly actor: Actor }
  | { readonly kind: "verifyRef"; readonly actor: Actor; readonly refFrom: Actor }
  | { readonly kind: "presignedPut"; readonly bytes: Bytes; readonly bucket: "createOnly" | "overwrites" }
  | { readonly kind: "pause"; readonly actor: Actor; readonly before: CommitPoint }
  | { readonly kind: "resume"; readonly actor: Actor }
  | { readonly kind: "crashAfter"; readonly point: CommitPoint }
  | { readonly kind: "restartRouter" }
  | { readonly kind: "foreignObject" }
  | { readonly kind: "deleteFile" }
  | { readonly kind: "advanceClock"; readonly minutes: number };

export type Observed =
  | { readonly status: 200 }
  | { readonly status: 200; readonly result: Json }
  | { readonly status: number; readonly code: ServerErrorCode }
  | { readonly refError: "missing" | "invalid" | "expired" | "wrong_route" | "count" };

export type Expectation = {
  readonly responses: Readonly<Partial<Record<Actor, Observed>>>;
  readonly receipt: "none" | "pending" | "stored" | "rejected" | "complete";
  readonly object: "absent" | "ours" | "foreign";
  readonly hookCalls: number;
};

export type Schedule = {
  readonly name: string;
  readonly commands: readonly Command[];
  readonly expect: Expectation;
};

const handlerGrant: Command = { kind: "authorize", actor: "R0", transport: "handler", key: "fresh" };
const directGrant: Command = { kind: "authorize", actor: "R0", transport: "direct", key: "fresh" };
const call = (n: number): Observed => ({ status: 200, result: { call: n } });

const crashSchedule = (point: CommitPoint, hookCalls: number): Schedule => ({
  name: `crash after ${point}, restart, retry converges`,
  commands: [
    handlerGrant,
    { kind: "crashAfter", point },
    { kind: "handlerPut", actor: "R1", bytes: "valid" },
    { kind: "restartRouter" },
    { kind: "handlerPut", actor: "R2", bytes: "valid" },
  ],
  expect: { responses: { R2: call(hookCalls) }, receipt: "complete", object: "ours", hookCalls },
});

export const adversarialSchedules: readonly Schedule[] = [
  {
    name: "late stored write after complete never downgrades",
    commands: [
      handlerGrant,
      { kind: "pause", actor: "R1", before: "verdict" },
      { kind: "handlerPut", actor: "R1", bytes: "valid" },
      { kind: "handlerPut", actor: "R2", bytes: "valid" },
      { kind: "resume", actor: "R1" },
    ],
    expect: { responses: { R1: call(1), R2: call(1) }, receipt: "complete", object: "ours", hookCalls: 1 },
  },
  {
    name: "two concurrent hooks with different JSON both return the winner",
    commands: [
      handlerGrant,
      { kind: "pause", actor: "R1", before: "complete" },
      { kind: "pause", actor: "R2", before: "complete" },
      { kind: "handlerPut", actor: "R1", bytes: "valid" },
      { kind: "handlerPut", actor: "R2", bytes: "valid" },
      { kind: "resume", actor: "R2" },
      { kind: "resume", actor: "R1" },
      { kind: "handlerPut", actor: "R3", bytes: "valid" },
    ],
    expect: {
      responses: { R1: call(2), R2: call(2), R3: call(2) },
      receipt: "complete",
      object: "ours",
      hookCalls: 2,
    },
  },
  crashSchedule("object", 1),
  crashSchedule("verdict", 1),
  crashSchedule("hook", 2),
  crashSchedule("complete", 1),
  {
    name: "foreign object at the key is never adopted, overwritten or deleted",
    commands: [handlerGrant, { kind: "foreignObject" }, { kind: "handlerPut", actor: "R1", bytes: "valid" }],
    expect: { responses: { R1: { status: 500, code: "server" } }, receipt: "pending", object: "foreign", hookCalls: 0 },
  },
  {
    name: "foreign object at a direct key fails complete and stays untouched",
    commands: [directGrant, { kind: "foreignObject" }, { kind: "complete", actor: "R1" }],
    expect: { responses: { R1: { status: 500, code: "server" } }, receipt: "pending", object: "foreign", hookCalls: 0 },
  },
  {
    name: "token expiry mid-retry leaves stored and runs no hook",
    commands: [
      handlerGrant,
      { kind: "crashAfter", point: "verdict" },
      { kind: "handlerPut", actor: "R1", bytes: "valid" },
      { kind: "advanceClock", minutes: 11 },
      { kind: "handlerPut", actor: "R2", bytes: "valid" },
    ],
    expect: { responses: { R2: { status: 401, code: "expired" } }, receipt: "stored", object: "ours", hookCalls: 0 },
  },
  {
    name: "delete then key reuse keeps the key burned and replays the old result",
    commands: [
      handlerGrant,
      { kind: "handlerPut", actor: "R1", bytes: "valid" },
      { kind: "deleteFile" },
      { kind: "authorize", actor: "R2", transport: "handler", key: "reuse" },
      { kind: "handlerPut", actor: "R3", bytes: "valid" },
      { kind: "verifyRef", actor: "V", refFrom: "R3" },
    ],
    expect: {
      responses: { R1: call(1), R2: { status: 500, code: "server" }, R3: call(1), V: { refError: "invalid" } },
      receipt: "complete",
      object: "absent",
      hookCalls: 1,
    },
  },
  {
    name: "a direct-upload token presented to the handler PUT is refused before storage",
    commands: [directGrant, { kind: "handlerPut", actor: "R1", bytes: "valid" }],
    expect: { responses: { R1: { status: 403, code: "forbidden" } }, receipt: "pending", object: "absent", hookCalls: 0 },
  },
  {
    name: "stale cleaner: rejected verdict refuses later valid bytes and deletes nothing",
    commands: [
      directGrant,
      { kind: "presignedPut", bytes: "wrongType", bucket: "overwrites" },
      { kind: "pause", actor: "R2", before: "verdict" },
      { kind: "complete", actor: "R2" },
      { kind: "complete", actor: "R1" },
      { kind: "presignedPut", bytes: "valid", bucket: "overwrites" },
      { kind: "complete", actor: "R3" },
      { kind: "resume", actor: "R2" },
    ],
    expect: {
      responses: {
        R1: { status: 415, code: "invalid_type" },
        R2: { status: 415, code: "invalid_type" },
        R3: { status: 415, code: "invalid_type" },
      },
      receipt: "rejected",
      object: "ours",
      hookCalls: 0,
    },
  },
  {
    name: "stale cleaner on a create-only bucket: the second presigned PUT is refused, nothing deleted",
    commands: [
      directGrant,
      { kind: "presignedPut", bytes: "wrongType", bucket: "createOnly" },
      { kind: "pause", actor: "R2", before: "verdict" },
      { kind: "complete", actor: "R2" },
      { kind: "complete", actor: "R1" },
      { kind: "presignedPut", bytes: "valid", bucket: "createOnly" },
      { kind: "complete", actor: "R3" },
      { kind: "resume", actor: "R2" },
    ],
    expect: {
      responses: {
        R1: { status: 415, code: "invalid_type" },
        R2: { status: 415, code: "invalid_type" },
        R3: { status: 415, code: "invalid_type" },
      },
      receipt: "rejected",
      object: "ours",
      hookCalls: 0,
    },
  },
];

export interface ReceiptHarness {
  run(schedule: Schedule): Effect.Effect<void, ScheduleMismatch>;
}
export type ScheduleMismatch = {
  readonly schedule: string;
  readonly step: number;
  readonly expected: unknown;
  readonly actual: unknown;
};

export function makeReceiptHarness(): Effect.Effect<ReceiptHarness> {
  // TODO Fresh memoryStorage per case behind a fault wrapper written with defineStorage: pause/crash at named commit
  // TODO points by matching the key it writes (object key, verdict.json, complete.json). Hook appends to a log and
  // TODO returns { call: n }. Requests go through fetchEffect, keeping the @effect/vitest TestClock; never runPromise.
  // TODO restartRouter rebuilds createPuppy over the SAME storage, proving recovery reads only persisted facts.
  // TODO Observations: decoded HTTP bodies, public Storage.head ownership, the receipt projection, the hook log.
  throw new Error("not implemented");
}

// TODO Generated model (needs fast-check, not installed where this sketch was checked): fc.commands over the Command
// TODO union with fc.constantFrom actors and points, run per case against a pure model that tracks only key owner,
// TODO receipt status, winning result and hook-call bounds. Invariants after every command: no receipt status ever
// TODO decreases; once complete, every 200 carries the winning result; a foreign or rejected object is never deleted
// TODO and never yields a ref; hooks never run after complete or rejected. Plant mutants before trusting it: skip
// TODO uploadId equality, overwrite complete, delete on mismatch, ignore token target, and return the loser's result.
