import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { absurd } from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import * as fc from "fast-check";
import { createPuppy } from "puppy/server";
import type { Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

import type { Json } from "#protocol";

import { RefRejected } from "../../src/server/failures.js";
import { verifyRef } from "../../src/server/files.js";
import { fetchEffect } from "../../src/server/http.js";
import { coreRouter } from "../../src/server/route.js";
import { webCryptoLayer } from "../../src/server/services.js";
import { presigningStorage } from "./bucket.js";
import {
  authorizeRequest,
  declared,
  endpoint,
  headOf,
  jpeg,
  objectBytes,
  origin,
  png,
  probeStorage,
  putRequest,
  readJson,
  readResponse,
  removeObject,
  secret,
  storeObject,
} from "./fixtures.js";

type Route = "avatar" | "fixed" | "direct";

type Bytes = "valid" | "wrongType" | "oversize" | "short";

type Point = "object" | "verdict" | "hook" | "complete";

type Status = "pending" | "stored" | "rejected" | "complete";

const sharedKey = "shared/logo.png";

const verdictOf = (id: string) => `.puppy/receipt-states/${id}/verdict.json`;

const completeOf = (id: string) => `.puppy/receipt-states/${id}/complete.json`;

const bodies: Readonly<Record<Bytes, Uint8Array>> = {
  oversize: Uint8Array.of(...png, 0),
  short: png.subarray(0, 11),
  valid: png,
  wrongType: jpeg,
};

const authorized = Schema.decodeUnknownEffect(
  Schema.Struct({
    files: Schema.Tuple([
      Schema.Struct({
        id: Schema.String,
        target: Schema.Struct({
          headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          url: Schema.String,
        }),
        token: Schema.String,
      }),
    ]),
  })
);

const refOf = Schema.decodeUnknownEffect(Schema.Struct({ ref: Schema.String }));

const withResult = Schema.Struct({
  result: Schema.Struct({ call: Schema.Finite }),
});

const resultOf = Schema.decodeUnknownEffect(withResult);

const verdictBody = Schema.Struct({
  status: Schema.Literals(["stored", "rejected"]),
});

interface Grant {
  readonly id: string;
  readonly key: string;
  readonly route: Route;
  readonly token: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

interface Outcome {
  readonly status: number;
  readonly body: unknown;
}

const harnessWith = (context: Context.Context<never>) => {
  const storage = memoryStorage();
  const probe = probeStorage(storage);
  const hooks = { calls: 0 };

  const bucket = presigningStorage(storage, {
    context,
    origin: () => "http://bucket.test",
  });

  const direct: Storage = {
    ...probe.storage,
    id: "direct",
    presign: bucket.storage.presign,
  };

  const counted = () => {
    hooks.calls += 1;

    return { call: hooks.calls };
  };

  const build = () => {
    const p = createPuppy({ secret, storage: probe.storage });

    return coreRouter(
      p.router({
        avatar: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          onUploaded: counted,
        }),
        direct: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          onUploaded: counted,
          storage: direct,
        }),
        fixed: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          key: () => sharedKey,
          onUploaded: counted,
        }),
      })
    );
  };

  const state = { core: build() };

  const exchange = (request: Request): Effect.Effect<Outcome> =>
    Effect.suspend(() =>
      fetchEffect(state.core, request, Effect.succeed({}))
    ).pipe(
      Effect.flatMap(readResponse),
      Effect.provide(webCryptoLayer(globalThis.crypto))
    );

  const authorize = (route: Route) =>
    exchange(
      authorizeRequest(route, JSON.stringify({ files: [declared()] }))
    ).pipe(
      Effect.flatMap((outcome) =>
        outcome.status === 200
          ? authorized(outcome.body).pipe(
              Effect.orDie,
              Effect.map(({ files: [file] }): Grant | number => ({
                headers: file.target.headers ?? {},
                id: file.id,
                key: route === "fixed" ? sharedKey : `${file.id}.png`,
                route,
                token: file.token,
                url: file.target.url,
              }))
            )
          : Effect.succeed(outcome.status)
      )
    );

  const put = (grant: Grant, bytes: Bytes = "valid") =>
    exchange(
      putRequest(`${endpoint}?route=${grant.route}`, grant.token, bodies[bytes])
    );

  const bucketPut = (grant: Grant, bytes: Bytes = "valid") =>
    Effect.promise(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands the bucket's Promise to Effect
      () =>
        bucket.handle(
          new Request(grant.url, {
            body: new Uint8Array(bodies[bytes]),
            headers: {
              ...grant.headers,
              "content-length": String(bodies[bytes].byteLength),
            },
            method: "PUT",
          })
        )
    ).pipe(Effect.map((response) => response.status));

  const complete = (grant: Grant) =>
    exchange(
      new Request(`${endpoint}?route=${grant.route}&action=complete`, {
        headers: { origin, "x-puppy-token": grant.token },
        method: "POST",
      })
    );

  const status = (id: string): Effect.Effect<Status> =>
    Effect.gen(function* observeStatus() {
      if ((yield* readJson(storage, completeOf(id), withResult)) !== null) {
        return "complete";
      }

      const verdict = yield* readJson(storage, verdictOf(id), verdictBody);

      return verdict?.status ?? "pending";
    });

  const owner = (key: string) =>
    headOf(storage, key).pipe(Effect.map((head) => head?.uploadId ?? null));

  const restart = () => {
    state.core = build();
  };

  const verify = (route: Route, outcome: Outcome) =>
    refOf(outcome.body).pipe(
      Effect.orDie,
      Effect.flatMap(({ ref }) =>
        Effect.suspend(() => {
          const core = state.core.routes.get(route);

          return core === undefined
            ? Effect.die(`route ${route} is missing`)
            : verifyRef(state.core, core, ref);
        })
      ),
      Effect.provide(webCryptoLayer(globalThis.crypto))
    );

  const grant = (route: Route) =>
    authorize(route).pipe(
      Effect.filterOrElse(
        (answer): answer is Grant => !Predicate.isNumber(answer),
        (answer) => Effect.die(`authorize answered ${answer}`)
      )
    );

  return {
    authorize,
    bucketPut,
    complete,
    grant,
    hooks,
    owner,
    probe,
    put,
    restart,
    status,
    storage,
    verify,
  };
};

const harness = Effect.map(Effect.context(), harnessWith);

type Harness = ReturnType<typeof harnessWith>;

const call = (n: number) => ({ result: { call: n } });

describe("receipt schedules", () => {
  it.effect("1. a late stored write after complete never downgrades", () =>
    Effect.gen(function* lateVerdict() {
      const h = yield* harness;
      const grant = yield* h.grant("avatar");
      const paused = h.probe.hold((key) => key === verdictOf(grant.id));

      const r1 = yield* Effect.forkChild(h.put(grant));

      yield* paused.arrived;

      const r2 = yield* h.put(grant);

      yield* paused.release;

      const first = yield* Fiber.join(r1);

      expect([first.status, r2.status]).toEqual([200, 200]);
      expect(first.body).toMatchObject(call(1));
      expect(r2.body).toMatchObject(call(1));
      expect(yield* h.status(grant.id)).toBe("complete");
      expect(yield* h.owner(grant.key)).toBe(grant.id);
      expect(h.hooks.calls).toBe(1);
    })
  );

  it.effect(
    "2. two concurrent hooks both return the first durable result",
    () =>
      Effect.gen(function* concurrentHooks() {
        const h = yield* harness;
        const grant = yield* h.grant("avatar");
        const atComplete = (key: string) => key === completeOf(grant.id);
        const first = h.probe.hold(atComplete);
        const second = h.probe.hold(atComplete);

        const r1 = yield* Effect.forkChild(h.put(grant));

        yield* first.arrived;

        const r2 = yield* Effect.forkChild(h.put(grant));

        yield* second.arrived;
        yield* second.release;

        const winner = yield* Fiber.join(r2);

        yield* first.release;

        const loser = yield* Fiber.join(r1);
        const later = yield* h.put(grant);

        expect(winner.body).toMatchObject(call(2));
        expect(loser.body).toMatchObject(call(2));
        expect(later.body).toMatchObject(call(2));
        expect(h.hooks.calls).toBe(2);
      })
  );

  it.effect.each([
    ["object", 1],
    ["verdict", 1],
    ["hook", 2],
    ["complete", 1],
  ] as const)("3. a crash after %s converges on retry", ([point, calls]) =>
    Effect.gen(function* crashRetry() {
      const h = yield* harness;
      const grant = yield* h.grant("avatar");

      const keys: Readonly<Record<Point, string>> = {
        complete: completeOf(grant.id),
        hook: completeOf(grant.id),
        object: grant.key,
        verdict: verdictOf(grant.id),
      };

      const at = (key: string) => key === keys[point];

      if (point === "hook") {
        h.probe.crashBefore(at);
      } else {
        h.probe.crashAfter(at);
      }

      const crashed = yield* h.put(grant);

      h.restart();

      const retried = yield* h.put(grant);

      expect(crashed.status).toBe(500);
      expect(retried.status).toBe(200);
      expect(retried.body).toMatchObject(call(calls));
      expect(yield* h.status(grant.id)).toBe("complete");
      expect(h.hooks.calls).toBe(calls);
    })
  );

  it.effect("4. a foreign object at the key is never adopted or touched", () =>
    Effect.gen(function* foreignObject() {
      const h = yield* harness;
      const grant = yield* h.grant("avatar");

      yield* storeObject(h.storage, grant.key, "foreign", jpeg);

      const response = yield* h.put(grant);

      expect(response.status).toBe(500);
      expect(response.body).toMatchObject({ code: "server" });
      expect(yield* headOf(h.storage, grant.key)).toEqual({
        size: 12,
        type: "image/png",
        uploadId: "foreign",
      });
      expect(yield* h.status(grant.id)).toBe("pending");
      expect(h.hooks.calls).toBe(0);
    })
  );

  it.effect(
    "4. a foreign object at the key is never adopted by a direct complete",
    () =>
      Effect.gen(function* foreignObjectDirect() {
        const h = yield* harness;
        const grant = yield* h.grant("direct");

        yield* storeObject(h.storage, grant.key, "foreign", jpeg);

        const response = yield* h.complete(grant);

        expect(response.status).toBe(500);
        expect(response.body).toMatchObject({ code: "server" });
        expect(yield* headOf(h.storage, grant.key)).toEqual({
          size: 12,
          type: "image/png",
          uploadId: "foreign",
        });
        expect(yield* h.status(grant.id)).toBe("pending");
        expect(h.hooks.calls).toBe(0);
      })
  );

  it.effect("5. an expired token cannot finish a stored upload", () =>
    Effect.gen(function* expiredRetry() {
      const h = yield* harness;
      const grant = yield* h.grant("avatar");

      h.probe.crashAfter((key) => key === verdictOf(grant.id));

      yield* h.put(grant);
      yield* TestClock.adjust("11 minutes");

      const retried = yield* h.put(grant);

      expect(retried.status).toBe(401);
      expect(retried.body).toMatchObject({ code: "expired" });
      expect(yield* h.status(grant.id)).toBe("stored");
      expect(h.hooks.calls).toBe(0);
    })
  );

  it.effect("6. a deleted file stays reserved and its ref fails", () =>
    Effect.gen(function* deleteThenReuse() {
      const h = yield* harness;
      const grant = yield* h.grant("fixed");

      const r1 = yield* h.put(grant);

      yield* removeObject(h.storage, grant.key);

      const r2 = yield* h.authorize("fixed");
      const r3 = yield* h.put(grant);

      expect(r1.body).toMatchObject(call(1));
      expect(r2).toBe(500);
      expect(r3.body).toMatchObject(call(1));
      expect(yield* Effect.flip(h.verify("fixed", r3))).toStrictEqual(
        new RefRejected({ code: "invalid" })
      );
      expect(yield* h.owner(grant.key)).toBeNull();
      expect(h.hooks.calls).toBe(1);
    })
  );

  it.effect(
    "7. a direct token presented to the handler PUT is refused before any storage call",
    () =>
      Effect.gen(function* directAtHandler() {
        const h = yield* harness;
        const grant = yield* h.grant("direct");
        const seen = h.probe.calls.length;

        const response = yield* h.put(grant);

        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({ code: "forbidden" });
        expect(h.probe.calls.slice(seen)).toEqual([]);
        expect(yield* h.status(grant.id)).toBe("pending");
        expect(yield* h.owner(grant.key)).toBeNull();
        expect(h.hooks.calls).toBe(0);
      })
  );

  it.effect.each([
    ["an overwriting bucket", true],
    ["a create-only bucket", false],
  ] as const)(
    "8. the cleanup schedule through %s keeps the rejected verdict and deletes nothing",
    ([, overwriting]) =>
      Effect.gen(function* cleanupSchedule() {
        const h = yield* harness;
        const grant = yield* h.grant("direct");

        expect(yield* h.bucketPut(grant, "wrongType")).toBe(200);

        const paused = h.probe.hold((key) => key === verdictOf(grant.id));
        const r2 = yield* Effect.forkChild(h.complete(grant));

        yield* paused.arrived;

        const r1 = yield* h.complete(grant);

        if (overwriting) {
          yield* storeObject(
            h.storage,
            grant.key,
            grant.id,
            png,
            "image/png",
            false
          );
        } else {
          expect(yield* h.bucketPut(grant, "valid")).toBe(412);
        }

        const r3 = yield* h.complete(grant);

        yield* paused.release;

        const second = yield* Fiber.join(r2);

        expect([r1.status, r3.status, second.status]).toEqual([415, 415, 415]);
        expect(r1.body).toMatchObject({ code: "invalid_type" });
        expect(second.body).toMatchObject({ code: "invalid_type" });
        expect(yield* h.status(grant.id)).toBe("rejected");
        expect(yield* objectBytes(h.storage, grant.key)).toEqual(
          overwriting ? png : jpeg
        );
        expect(h.hooks.calls).toBe(0);
      })
  );
});

type Command =
  | { readonly kind: "authorize"; readonly route: Route }
  | {
      readonly kind: "put";
      readonly grant: number;
      readonly bytes: Bytes;
      readonly crash: Point | null;
    }
  | { readonly kind: "race"; readonly grant: number; readonly count: number }
  | {
      readonly kind: "bucketPut";
      readonly grant: number;
      readonly bytes: Bytes;
    }
  | {
      readonly kind: "complete";
      readonly grant: number;
      readonly crash: Exclude<Point, "object"> | null;
    }
  | {
      readonly kind: "foreign" | "deleteObject" | "purge";
      readonly grant: number;
    }
  | { readonly kind: "restart" }
  | { readonly kind: "advance"; readonly minutes: number };

interface ModelGrant extends Grant {
  readonly issuedAt: number;
  status: Status;
  result: Json | null;
}

interface Slot {
  manifest: ModelGrant | null;
  object: "absent" | "ours" | "mismatched" | "foreign";
}

interface Model {
  now: number;
  calls: number;
  readonly grants: ModelGrant[];
  readonly slots: Map<string, Slot>;
}

interface Expected {
  readonly status: number;
  readonly result: Json | null;
  readonly hooks: number;
}

const refused: Readonly<Record<Exclude<Bytes, "valid">, number>> = {
  oversize: 413,
  short: 400,
  wrongType: 415,
};

const rank: Readonly<Record<Status, number>> = {
  complete: 3,
  pending: 0,
  rejected: 3,
  stored: 1,
};

const fail = (status: number): Expected => ({ hooks: 0, result: null, status });

const lifetime: Readonly<Record<Route, number>> = {
  avatar: 10,
  direct: 60,
  fixed: 10,
};

const expired = (model: Model, grant: ModelGrant) =>
  model.now - grant.issuedAt > lifetime[grant.route];

const finishing = (
  model: Model,
  grant: ModelGrant,
  crash: Point | null,
  count: number
): Expected => {
  model.calls += count;

  if (crash === "hook") {
    return fail(500);
  }

  grant.status = "complete";
  grant.result = count === 1 ? { call: model.calls } : null;

  return {
    hooks: count,
    result: grant.result,
    status: crash === "complete" ? 500 : 200,
  };
};

const expectPut = (
  model: Model,
  grant: ModelGrant,
  bytes: Bytes,
  crash: Point | null,
  count: number
): Expected => {
  const slot = model.slots.get(grant.key);

  if (expired(model, grant)) {
    return fail(401);
  }

  if (grant.route === "direct") {
    return fail(403);
  }

  if (slot?.manifest !== grant) {
    return fail(500);
  }

  if (grant.status === "complete") {
    return { hooks: 0, result: grant.result, status: 200 };
  }

  if (grant.status === "pending") {
    if (slot.object === "foreign") {
      return fail(500);
    }

    if (slot.object === "absent") {
      if (bytes !== "valid") {
        return fail(refused[bytes]);
      }

      slot.object = "ours";

      if (crash === "object") {
        return fail(500);
      }
    }

    grant.status = "stored";

    if (crash === "verdict") {
      return fail(500);
    }
  }

  return finishing(model, grant, crash, count);
};

const expectBucketPut = (
  model: Model,
  grant: ModelGrant,
  bytes: Bytes
): number => {
  const slot = model.slots.get(grant.key);

  if (expired(model, grant) || bytes === "oversize" || bytes === "short") {
    return 403;
  }

  if (slot === undefined || slot.object !== "absent") {
    return 412;
  }

  slot.object = bytes === "valid" ? "ours" : "mismatched";

  return 200;
};

const expectComplete = (
  model: Model,
  grant: ModelGrant,
  crash: Point | null
): Expected => {
  const slot = model.slots.get(grant.key);

  if (expired(model, grant)) {
    return fail(401);
  }

  if (slot?.manifest !== grant) {
    return fail(500);
  }

  if (grant.status === "complete") {
    return { hooks: 0, result: grant.result, status: 200 };
  }

  if (grant.status === "rejected") {
    return fail(refused.wrongType);
  }

  if (grant.status === "pending") {
    switch (slot.object) {
      case "absent": {
        return fail(400);
      }

      case "foreign": {
        return fail(500);
      }

      case "mismatched": {
        grant.status = "rejected";

        return fail(crash === "verdict" ? 500 : refused.wrongType);
      }

      case "ours": {
        grant.status = "stored";

        if (crash === "verdict") {
          return fail(500);
        }

        break;
      }

      default: {
        return absurd(slot.object);
      }
    }
  }

  return finishing(model, grant, crash, 1);
};

class Violation extends Data.TaggedError("Violation")<{
  readonly message: string;
}> {}

const check = (holds: boolean, message: () => string) =>
  holds ? Effect.void : Effect.fail(new Violation({ message: message() }));

const crashKey = (grant: Grant, point: Point): string =>
  ({
    complete: completeOf(grant.id),
    hook: completeOf(grant.id),
    object: grant.key,
    verdict: verdictOf(grant.id),
  })[point];

const race = (h: Harness, grant: Grant, count: number) =>
  Effect.gen(function* raceRetries() {
    const holds = Array.from({ length: count }, () =>
      h.probe.hold((key) => key === completeOf(grant.id))
    );

    const events = yield* Queue.unbounded<number | "settled">();

    yield* Effect.all(
      holds.map((hold, index) =>
        Effect.forkChild(
          hold.arrived.pipe(Effect.andThen(Queue.offer(events, index)))
        )
      )
    );

    const requests = yield* Effect.all(
      holds.map(() =>
        Effect.forkChild(
          h.put(grant).pipe(Effect.ensuring(Queue.offer(events, "settled")))
        )
      )
    );

    const first = yield* Effect.all(holds.map(() => Queue.take(events)));
    const arrivals = first.filter(Predicate.isNumber).toReversed();

    for (const index of arrivals) {
      yield* holds[index]?.release ?? Effect.void;
      yield* holds[index]?.written ?? Effect.void;
    }

    h.probe.clearFaults();

    return yield* Fiber.joinAll(requests);
  });

const pick = (model: Model, index: number): ModelGrant | undefined =>
  model.grants[index % model.grants.length];

const pickDirect = (model: Model, index: number): ModelGrant | undefined => {
  const direct = model.grants.filter(({ route }) => route === "direct");

  return direct[index % direct.length];
};

const authorizeStep = (h: Harness, model: Model, route: Route) =>
  Effect.gen(function* authorizeGrant() {
    const slot = model.slots.get(sharedKey);

    const taken =
      route === "fixed" &&
      slot !== undefined &&
      (slot.manifest !== null || slot.object !== "absent");

    const answer = yield* h.authorize(route);

    yield* check(
      Predicate.isNumber(answer) === taken,
      () => `authorize ${route} answered ${JSON.stringify(answer)}`
    );

    if (!Predicate.isNumber(answer)) {
      const grant: ModelGrant = {
        ...answer,
        issuedAt: model.now,
        result: null,
        status: "pending",
      };

      model.grants.push(grant);
      model.slots.set(grant.key, { manifest: grant, object: "absent" });
    }
  });

const armCrash = (h: Harness, grant: Grant, crash: Point | null) => {
  if (crash === null) {
    return;
  }

  const at = (key: string) => key === crashKey(grant, crash);

  if (crash === "hook") {
    h.probe.crashBefore(at);
  } else {
    h.probe.crashAfter(at);
  }
};

type Delivery = Extract<
  Command,
  { readonly kind: "put" | "race" | "complete" }
>;

interface Attempt {
  readonly crash: Point | null;
  readonly expected: Expected;
  readonly send: Effect.Effect<readonly Outcome[]>;
}

const attempt = (
  h: Harness,
  model: Model,
  grant: ModelGrant,
  command: Delivery
): Attempt => {
  switch (command.kind) {
    case "put": {
      return {
        crash: command.crash,
        expected: expectPut(model, grant, command.bytes, command.crash, 1),
        send: Effect.map(h.put(grant, command.bytes), (outcome) => [outcome]),
      };
    }

    case "race": {
      return {
        crash: null,
        expected: expectPut(model, grant, "valid", null, command.count),
        send: race(h, grant, command.count),
      };
    }

    case "complete": {
      return {
        crash: command.crash,
        expected: expectComplete(model, grant, command.crash),
        send: Effect.map(h.complete(grant), (outcome) => [outcome]),
      };
    }

    default: {
      return absurd(command);
    }
  }
};

const uploadStep = (h: Harness, model: Model, command: Delivery) =>
  Effect.gen(function* uploadGrant() {
    const grant =
      command.kind === "complete"
        ? pickDirect(model, command.grant)
        : pick(model, command.grant);

    if (grant === undefined) {
      return;
    }

    const callsBefore = model.calls;
    const { crash, expected, send } = attempt(h, model, grant, command);

    armCrash(h, grant, crash);

    const responses = yield* send;

    h.probe.clearFaults();

    yield* check(
      responses.every((response) => response.status === expected.status),
      () =>
        `${command.kind} expected ${expected.status} for every response, got ${responses.map((response) => response.status).join(", ")}`
    );

    if (expected.status !== 200) {
      return;
    }

    const results = yield* Effect.all(
      responses.map((response) =>
        Effect.orDie(resultOf(response.body)).pipe(
          Effect.map(({ result }) => result)
        )
      )
    );

    const witness = yield* readJson(
      h.storage,
      completeOf(grant.id),
      withResult
    ).pipe(
      Effect.flatMap((value) =>
        value === null
          ? Effect.die("no complete witness")
          : Effect.succeed(value.result)
      )
    );

    yield* check(
      results.every((result) => Equal.equals(result, witness)),
      () =>
        `responses ${JSON.stringify(results)} differ from the complete witness ${JSON.stringify(witness)}`
    );

    if (grant.result === null) {
      yield* check(
        witness.call > callsBefore && witness.call <= model.calls,
        () => `the winning call ${witness.call} ran outside this race`
      );

      grant.result = witness;
    }

    yield* check(
      Equal.equals(witness, grant.result),
      () =>
        `complete result ${JSON.stringify(witness)} differs from the model ${JSON.stringify(grant.result)}`
    );
  });

const bucketStep = (
  h: Harness,
  model: Model,
  command: Extract<Command, { readonly kind: "bucketPut" }>
) =>
  Effect.gen(function* bucketGrant() {
    const grant = pickDirect(model, command.grant);

    if (grant === undefined) {
      return;
    }

    const expected = expectBucketPut(model, grant, command.bytes);
    const status = yield* h.bucketPut(grant, command.bytes);

    yield* check(
      status === expected,
      () => `bucket PUT expected ${expected}, got ${status}`
    );
  });

const objectStep = (
  h: Harness,
  model: Model,
  command: Extract<
    Command,
    { readonly kind: "foreign" | "deleteObject" | "purge" }
  >
) =>
  Effect.gen(function* changeObject() {
    const grant = pick(model, command.grant);
    const slot = grant && model.slots.get(grant.key);

    if (grant === undefined || slot === undefined) {
      return;
    }

    if (command.kind === "foreign") {
      if (slot.object === "absent") {
        yield* storeObject(h.storage, grant.key, "foreign", jpeg);
        slot.object = "foreign";
      }

      return;
    }

    yield* removeObject(h.storage, grant.key);
    slot.object = "absent";

    if (command.kind === "purge") {
      yield* removeObject(h.storage, `.puppy/receipts/${grant.key}.json`);
      slot.manifest = null;
    }
  });

const apply = (
  h: Harness,
  model: Model,
  command: Command
): Effect.Effect<void, Violation> => {
  switch (command.kind) {
    case "authorize": {
      return authorizeStep(h, model, command.route);
    }

    case "put":
    case "race":
    case "complete": {
      return uploadStep(h, model, command);
    }

    case "bucketPut": {
      return bucketStep(h, model, command);
    }

    case "foreign":
    case "deleteObject":
    case "purge": {
      return objectStep(h, model, command);
    }

    case "restart": {
      return Effect.sync(h.restart);
    }

    case "advance": {
      return TestClock.adjust(`${command.minutes} minutes`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            model.now += command.minutes;
          })
        )
      );
    }

    default: {
      return Effect.void;
    }
  }
};

const verify = (
  h: Harness,
  model: Model,
  seen: Map<string, Status>
): Effect.Effect<void, Violation> =>
  Effect.gen(function* verifyInvariants() {
    yield* check(
      h.hooks.calls === model.calls,
      () =>
        `onUploaded ran ${h.hooks.calls} times, the model allows ${model.calls}`
    );

    for (const grant of model.grants) {
      const status = yield* h.status(grant.id);
      const before = seen.get(grant.id) ?? "pending";

      yield* check(
        rank[status] >= rank[before],
        () => `receipt ${grant.id} went from ${before} to ${status}`
      );
      yield* check(
        status === grant.status,
        () => `receipt ${grant.id} is ${status}, the model says ${grant.status}`
      );

      seen.set(grant.id, status);
    }

    for (const [key, slot] of model.slots) {
      const owner = yield* h.owner(key);

      yield* check(
        slot.object !== "foreign" || owner === "foreign",
        () => `the foreign object at ${key} was replaced by ${String(owner)}`
      );
    }
  });

const runSequence = (commands: readonly Command[]) =>
  Effect.gen(function* runCommands() {
    const h = yield* harness;
    const model: Model = { calls: 0, grants: [], now: 0, slots: new Map() };
    const seen = new Map<string, Status>();

    for (const [step, command] of commands.entries()) {
      yield* apply(h, model, command).pipe(
        Effect.andThen(verify(h, model, seen)),
        Effect.mapError(
          (violation) =>
            new Violation({
              message: `step ${step} ${JSON.stringify(command)}: ${violation.message}`,
            })
        )
      );
    }
  });

const grantIndex = fc.nat({ max: 5 });

const command: fc.Arbitrary<Command> = fc.oneof(
  {
    arbitrary: fc.record({
      kind: fc.constant("authorize" as const),
      route: fc.constantFrom<Route>("avatar", "fixed", "direct", "direct"),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      bytes: fc.constantFrom<Bytes>(
        "valid",
        "valid",
        "wrongType",
        "oversize",
        "short"
      ),
      grant: grantIndex,
      kind: fc.constant("bucketPut" as const),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      crash: fc.constantFrom<Exclude<Point, "object"> | null>(
        null,
        null,
        null,
        "verdict",
        "hook",
        "complete"
      ),
      grant: grantIndex,
      kind: fc.constant("complete" as const),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      bytes: fc.constantFrom<Bytes>(
        "valid",
        "valid",
        "wrongType",
        "oversize",
        "short"
      ),
      crash: fc.constantFrom<Point | null>(
        null,
        null,
        null,
        "object",
        "verdict",
        "hook",
        "complete"
      ),
      grant: grantIndex,
      kind: fc.constant("put" as const),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      count: fc.integer({ max: 3, min: 2 }),
      grant: grantIndex,
      kind: fc.constant("race" as const),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      grant: grantIndex,
      kind: fc.constantFrom(
        "foreign" as const,
        "deleteObject" as const,
        "purge" as const
      ),
    }),
    weight: 2,
  },
  { arbitrary: fc.constant({ kind: "restart" as const }), weight: 1 },
  {
    arbitrary: fc.record({
      kind: fc.constant("advance" as const),
      minutes: fc.oneof(
        { arbitrary: fc.integer({ max: 6, min: 1 }), weight: 4 },
        { arbitrary: fc.constantFrom(11, 30, 61), weight: 2 }
      ),
    }),
    weight: 2,
  }
);

interface Job {
  readonly commands: readonly Command[];
  readonly settle: (failure: string | null) => void;
}

// oxlint-disable promise/avoid-new -- fast-check awaits each property run, and the queue worker settles the Promise from the test fiber
const enqueue =
  (jobs: Queue.Queue<Job>) =>
  // oxlint-disable-next-line typescript/promise-function-async -- fast-check awaits each property run, and the queue worker settles it from the test fiber
  (commands: readonly Command[]): Promise<void> =>
    // @effect-diagnostics-next-line newPromise:off -- fast-check awaits each property run, and the queue worker settles it from the test fiber under TestClock
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(jobs, {
        commands,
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
          fc.array(command, { maxLength: 20, minLength: 1 }),
          enqueue(jobs)
        ),
        { numRuns: 1000 }
      )
  );

describe("generated receipt model", () => {
  it.effect(
    "keeps every invariant across generated command sequences",
    () =>
      Effect.gen(function* generated() {
        const jobs = yield* Queue.unbounded<Job>();

        yield* Queue.take(jobs).pipe(
          Effect.flatMap((job) =>
            runSequence(job.commands).pipe(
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
