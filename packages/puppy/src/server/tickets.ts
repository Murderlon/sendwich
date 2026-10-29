import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import * as Result from "effect/Result";

import type {
  DecodeError,
  RefPayload,
  TokenPayload,
  UploadTarget,
} from "#protocol";
import { decodeJson, refPayload, tokenHeader, tokenPayload } from "#protocol";

import { BadRequest, RefRejected, TokenRejected } from "./failures.js";
import type { CoreRouter } from "./route.js";
import { Hmac } from "./services.js";

const minuteMillis = 60 * 1000;

const tokenTtlMillis: Readonly<Record<UploadTarget["kind"], number>> = {
  direct: 60 * minuteMillis,
  handler: 10 * minuteMillis,
};

export const presignWindowSeconds = 10 * 60;

const refTtlMillis = 60 * minuteMillis;

const tokenByteLimit = 6000;

export type Grant = Omit<
  TokenPayload,
  "version" | "purpose" | "issuedAt" | "expiresAt"
>;

type RefGrant = Omit<RefPayload, "version" | "purpose" | "expiresAt">;

type Purpose = (TokenPayload | RefPayload)["purpose"];

const encoder = new TextEncoder();

const decodeToken = decodeJson(tokenPayload);

const decodeRef = decodeJson(refPayload);

const seal = (
  router: CoreRouter,
  payload: TokenPayload | RefPayload
): Effect.Effect<string, never, Hmac> =>
  Effect.gen(function* sealPayload() {
    const hmac = yield* Hmac;
    const sealed = `${payload.purpose}.${Base64Url.encode(JSON.stringify(payload))}`;

    const signature = yield* hmac.sign(
      router.puppy.secrets[0],
      encoder.encode(sealed)
    );

    return `${sealed}.${Base64Url.encode(signature)}`;
  });

const open = <A>(
  router: CoreRouter,
  purpose: Purpose,
  decode: (text: string) => Result.Result<A, DecodeError>,
  encoded: string
): Effect.Effect<A, TokenRejected, Hmac> =>
  Effect.gen(function* openPayload() {
    const invalid = new TokenRejected({ reason: "invalid" });
    const parts = encoded.split(".");
    const [prefix = "", body = "", signature = ""] = parts;

    if (encoded.length > tokenByteLimit || parts.length !== 3) {
      return yield* invalid;
    }

    if (prefix !== purpose) {
      return yield* new TokenRejected({ reason: "purpose" });
    }

    const mac = Base64Url.decode(signature);

    if (Result.isFailure(mac)) {
      return yield* invalid;
    }

    const hmac = yield* Hmac;
    const message = encoder.encode(`${prefix}.${body}`);

    const verdicts = yield* Effect.all(
      router.puppy.secrets.map((secret) =>
        hmac.verify(secret, message, new Uint8Array(mac.success))
      )
    );

    if (!verdicts.includes(true)) {
      return yield* invalid;
    }

    return yield* Base64Url.decodeString(body).pipe(
      Result.flatMap(decode),
      Effect.fromResult,
      Effect.mapError(() => invalid)
    );
  });

const outlived = (
  router: CoreRouter,
  payload: TokenPayload | RefPayload
): Effect.Effect<boolean> =>
  Clock.currentTimeMillis.pipe(
    Effect.map(
      (now) =>
        now > payload.expiresAt ||
        router.routes.get(payload.route)?.storage.id !== payload.storageId
    )
  );

export interface SealedToken {
  readonly token: string;
  readonly expiresAt: number;
}

export const sealToken = (
  router: CoreRouter,
  grant: Grant
): Effect.Effect<SealedToken, BadRequest, Hmac> =>
  Effect.gen(function* sealGrant() {
    const issuedAt = yield* Clock.currentTimeMillis;
    const expiresAt = issuedAt + tokenTtlMillis[grant.target];

    const token = yield* seal(router, {
      ...grant,
      expiresAt,
      issuedAt,
      purpose: "upload",
      version: 1,
    });

    if (token.length > tokenByteLimit) {
      return yield* new BadRequest({
        field: undefined,
        reason: `The upload token for "${grant.file.name}" is ${token.length} bytes, over the ${tokenByteLimit}-byte limit of the ${tokenHeader} header. Send less input and file meta, or return smaller claims from authorize.`,
      });
    }

    return { expiresAt, token };
  });

export const openToken = (
  router: CoreRouter,
  token: string
): Effect.Effect<TokenPayload, TokenRejected, Hmac> =>
  Effect.gen(function* openGrant() {
    const payload = yield* open(router, "upload", decodeToken, token);

    if (yield* outlived(router, payload)) {
      return yield* new TokenRejected({ reason: "expired" });
    }

    return payload;
  });

export const sealRef = (
  router: CoreRouter,
  grant: RefGrant
): Effect.Effect<string, never, Hmac> =>
  Effect.gen(function* sealRefGrant() {
    const now = yield* Clock.currentTimeMillis;

    return yield* seal(router, {
      ...grant,
      expiresAt: now + refTtlMillis,
      purpose: "ref",
      version: 1,
    });
  });

export const openRef = (
  router: CoreRouter,
  ref: string
): Effect.Effect<RefPayload, RefRejected, Hmac> =>
  Effect.gen(function* openRefGrant() {
    const payload = yield* open(router, "ref", decodeRef, ref).pipe(
      Effect.mapError(() => new RefRejected({ code: "invalid" }))
    );

    if (yield* outlived(router, payload)) {
      return yield* new RefRejected({ code: "expired" });
    }

    return payload;
  });
