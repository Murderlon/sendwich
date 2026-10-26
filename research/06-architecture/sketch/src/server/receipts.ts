import type { Effect } from "effect";
import type { CompletedResponse, Json } from "#protocol";
import type { Grant, Rejection, StorageKey, VerifiedBytes } from "./domain.js";
import type { ReceiptCollision, UploadRejected } from "./errors.js";
import type { StoreError } from "./services.js";
import type { HookError } from "./route.js";
import type { CoreServices } from "./services.js";
import type { CoreRouter, CoreRoute } from "./route.js";

export type PendingManifest = Omit<Grant, "version" | "purpose"> & {
  readonly schemaVersion: 1;
  readonly status: "pending";
  readonly result: null;
};
export type VerdictWitness =
  | { readonly schemaVersion: 1; readonly status: "stored"; readonly bytes: VerifiedBytes }
  | { readonly schemaVersion: 1; readonly status: "rejected"; readonly rejection: Rejection };
export type CompleteWitness = {
  readonly schemaVersion: 1;
  readonly status: "complete";
  readonly bytes: VerifiedBytes;
  readonly result: Json;
};

export type Receipt =
  | { readonly status: "pending"; readonly grant: Grant }
  | { readonly status: "stored"; readonly grant: Grant; readonly bytes: VerifiedBytes }
  | { readonly status: "rejected"; readonly grant: Grant; readonly rejection: Rejection }
  | {
      readonly status: "complete";
      readonly grant: Grant;
      readonly bytes: VerifiedBytes;
      readonly result: Json;
    };
export type Stored = Extract<Receipt, { status: "stored" }>;
export type Complete = Extract<Receipt, { status: "complete" }>;
export type Verdict = Stored | Extract<Receipt, { status: "rejected" }>;

export type Resume =
  | { readonly kind: "replay"; readonly receipt: Complete }
  | { readonly kind: "finish"; readonly receipt: Stored }
  | { readonly kind: "publish"; readonly receipt: Extract<Receipt, { status: "pending" }> };

export function claim(
  grant: Grant,
): Effect.Effect<Receipt, StoreError | ReceiptCollision, CoreServices> {
  // TODO Create .puppy/receipts/<key>.json once using ifAbsent, containing pending grant and status/result projection.
  // TODO "exists" outcome: read and compare full immutable grant, not just id. Different id, route or binding is server collision.
  // TODO On initial claim head(key) must be absent. Never adopt even matching uploadId if the receipt did not preexist.
  // TODO A writer racing an outside object after this check is caught by atomic create-only PUT or complete ownership check.
  throw new Error("not implemented");
}

export function read(
  storageId: Grant["storageId"],
  key: StorageKey,
): Effect.Effect<Receipt | null, StoreError, CoreServices> {
  // TODO Read pending manifest, then complete witness, then verdict witness. Decode each at storage boundary.
  // TODO Witnesses live at .puppy/receipt-states/<id>/verdict.json and complete.json, bound to manifest identity.
  // TODO Join: complete dominates stored dominates pending; rejected is terminal and excludes stored by construction,
  // TODO because stored and rejected are the two values of ONE create-only verdict object. Nothing is ever overwritten.
  // TODO Complete carries its own byte facts, so reading complete never needs a consistent multi-object snapshot.
  throw new Error("not implemented");
}

export function resume(
  grant: Grant,
): Effect.Effect<Resume, StoreError | ReceiptCollision | UploadRejected, CoreServices> {
  // TODO Read existing receipt, authenticate full grant identity BEFORE any state branch, complete included.
  // TODO Missing receipt or a manifest for another id is a server collision, never reconstructed from bytes.
  // TODO complete: replay. stored: finish. rejected: fail UploadRejected with the recorded code, non-retryable, no write, no hook.
  // TODO pending + head absent: publish. A later direct transport answers BadRequest "PUT the bytes first" here.
  // TODO pending + head.uploadId === grant.id: content.verifyObject, then recordVerdict; stored continues to finish.
  // TODO pending + foreign or null uploadId: ReceiptCollision foreign_object. Never delete, never run a hook, never return a ref.
  throw new Error("not implemented");
}

export function recordVerdict(
  grant: Grant,
  verdict: VerdictWitness,
): Effect.Effect<Verdict, StoreError, CoreServices> {
  // TODO Create-only verdict witness. "written": return it. "exists": read the winner and return THE WINNER,
  // TODO even when this caller observed different bytes. First verdict wins; a rejected key stays burned forever.
  // TODO No path deletes the object at the key. Rejected bytes stay until a post-MVP sweeper.
  throw new Error("not implemented");
}

export function finish(
  router: CoreRouter,
  route: CoreRoute,
  request: Request,
  stored: Stored,
): Effect.Effect<Complete, StoreError | HookError, CoreServices> {
  // TODO Re-read complete first to avoid sequential duplicate hooks. A true concurrent race may still invoke hooks more than once.
  // TODO Resolve URL for the hook's file.url, invoke onUploaded with stable file.id, normalize void to null, validate JSON.
  // TODO Create complete witness ifAbsent with result and byte facts only. "exists": read and return the winner's result.
  // TODO Hook or JSON failure leaves stored and triggers best-effort onError without replacing original failure.
  // TODO Attach onError with Effect.onError, which observes the whole Cause, so an InvalidHookResult defect still runs it.
  throw new Error("not implemented");
}

export function respond(
  router: CoreRouter,
  complete: Complete,
): Effect.Effect<CompletedResponse<Json>, StoreError, CoreServices> {
  // TODO The only builder of a completed response, for first completions and replays alike.
  // TODO url = storage.url(key) now; ref = tickets.signRef(grant) with Clock now + refTtl. Nothing time-bound is stored,
  // TODO so a replay late in the token TTL still returns a ref with the full ref lifetime.
  throw new Error("not implemented");
}
