import { createPuppy, publicAccess } from "puppy/server";
import type { InferRoute, JsonSafe, StandardSchemaV1 } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import type { UploadRouter } from "../src/server/usage.example.js";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
export type AvatarClaims = Assert<
  Equal<NonNullable<UploadRouter["$types"]>["routes"]["avatar"]["claims"], { userId: string }>
>;
export type AttachmentResult = Assert<
  Equal<
    NonNullable<UploadRouter["$types"]>["routes"]["attachments"]["result"],
    { attachmentId: string }
  >
>;
export type ErrorData = Assert<
  Equal<NonNullable<UploadRouter["$types"]>["errorData"], { message: string; field: string | null }>
>;
interface InterfaceClaims {
  userId: string;
}
export type InterfacesAreJson = Assert<Equal<JsonSafe<InterfaceClaims>, InterfaceClaims>>;

declare const at: Date;
const p = createPuppy<{ userId: string }>()({
  storage: memoryStorage(),
  secret: "a-valid-test-secret-at-least-32-bytes",
});
const beforeAuthorize = p.route({ accept: ["image/png"] });
// @ts-expect-error TS2322 -- A route without authorize cannot enter the router.
p.router({ unsafe: beforeAuthorize });

// @ts-expect-error TS2322 -- Date claims cannot be signed as JSON.
beforeAuthorize.authorize(() => ({ at }));
const route = beforeAuthorize.authorize(({ ctx }) => ({ userId: ctx.userId }));
// @ts-expect-error TS2322 -- Date results cannot cross the wire as JSON.
route.onUploaded(() => ({ at }));
route.onUploaded(({ claims, file }) => ({ userId: claims.userId, key: file.key }));
const empty = route.onUploaded(() => {});
export type VoidToNull = Assert<Equal<InferRoute<typeof empty>["result"], null>>;

// @ts-expect-error TS2339 -- Later hooks receive signed claims, never session context.
route.onUploaded(({ ctx }) => ({ userId: ctx.userId }));
declare const transformed: StandardSchemaV1<string, { ticketId: string }>;
const transformedRoute = p
  .route({ accept: ["application/pdf"], input: transformed })
  .authorize(({ input }) => ({ ticketId: input.ticketId }));
export type InputStaysClientInput = Assert<
  Equal<InferRoute<typeof transformedRoute>["inputIn"], string>
>;
export type HookGetsSchemaOutput = Assert<
  Equal<InferRoute<typeof transformedRoute>["inputOut"], { ticketId: string }>
>;

declare const dateSchema: StandardSchemaV1<string, Date>;
// @ts-expect-error TS2322 -- Schema output must be JSON-safe before it enters a token.
p.route({ accept: ["application/pdf"], input: dateSchema });
const publicRoute = beforeAuthorize.authorize(publicAccess);
export type PublicResult = Assert<Equal<InferRoute<typeof publicRoute>["result"], null>>;

declare const request: Request;
declare const router: UploadRouter;
void router.serve(request, {
  context: () => ({ user: null }),
  authorize: {},
  // @ts-expect-error TS2353 -- The serve mount comes from the storage, never a second hand-synced path option.
  basePath: "/files",
});
