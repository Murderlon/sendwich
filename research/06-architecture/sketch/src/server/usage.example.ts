import { createPuppy, PuppyError, publicAccess, routeConfig } from "puppy/server";
import type { StandardSchemaV1 } from "puppy/server";
import { fsStorage } from "puppy/storage/fs";
import { Schema } from "effect";

type Context = { user: { id: string } | null };
declare const metaSchema: StandardSchemaV1<{ caption?: string }, { caption?: string }>;
declare const db: {
  updateAvatar(userId: string, key: string): Promise<void>;
  upsertAttachment(
    uploadId: string,
    ticketId: string,
    key: string,
    caption: string | undefined,
  ): Promise<{ id: string }>;
};

const TicketInput = Schema.Struct({ ticketId: Schema.String });

const p = createPuppy<Context>()({
  storage: fsStorage({ directory: "./uploads", publicUrl: "/files" }),
  secret: "development-only-secret-at-least-32-bytes",
  formatError: ({ error }) => ({ message: error.message, field: error.field ?? null }),
});

export const uploadRouter = p.router({
  avatar: p
    .route({ accept: ["image/*"], maxSize: "4MB", maxFiles: 1 })
    .authorize(({ ctx }) => {
      if (!ctx.user) throw new PuppyError("forbidden", "Sign in to change your avatar");
      return { userId: ctx.user.id };
    })
    .key(({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`)
    // @effect-diagnostics-next-line asyncFunction:off -- the caller's view of the public Promise API
    .onUploaded(async ({ claims, file }) => {
      await db.updateAvatar(claims.userId, file.key);
      return { avatarKey: file.key };
    }),
  attachments: p
    .route({
      accept: { "image/*": { maxSize: "8MB" }, "application/pdf": { maxSize: "32MB" } },
      maxFiles: 10,
      input: Schema.toStandardSchemaV1(TicketInput),
      fileMeta: metaSchema,
    })
    .authorize(({ ctx, input }) => {
      if (!ctx.user) throw new PuppyError("forbidden");
      return { ticketId: input.ticketId, userId: ctx.user.id };
    })
    .onError(({ error, file }) => {
      void [error.code, file.id];
    })
    // @effect-diagnostics-next-line asyncFunction:off -- the caller's view of the public Promise API
    .onUploaded(async ({ claims, file }) => {
      const row = await db.upsertAttachment(file.id, claims.ticketId, file.key, file.meta.caption);
      return { attachmentId: row.id };
    }),
  publicLogo: p
    .route({ accept: ["image/png", "image/svg+xml"], maxSize: "1MB", maxFiles: 1 })
    .authorize(publicAccess),
});

export type UploadRouter = typeof uploadRouter;
export const config = routeConfig(uploadRouter);

export function handle(request: Request, user: Context["user"]): Promise<Response> {
  return uploadRouter.fetch(request, { context: () => ({ user }) });
}

// @effect-diagnostics-next-line asyncFunction:off -- the caller's view of the public Promise API
export async function submit(form: FormData, userId: string): Promise<string> {
  const avatar = await uploadRouter.files.avatar.verify(form.get("avatar"));
  if (avatar.claims.userId !== userId) throw new PuppyError("forbidden");
  const docs = await uploadRouter.files.attachments.verifyAll(form.getAll("attachments"), {
    min: 1,
    max: 10,
  });
  docs.forEach((doc) => {
    void doc.claims.ticketId;
  });
  return avatar.key;
}

// @effect-diagnostics-next-line asyncFunction:off -- the caller's view of the public Promise API
export async function importLogo(body: Response): Promise<void> {
  await uploadRouter.files.avatar.put("imports/logo.png", body, { type: "image/png" });
  await uploadRouter.files.avatar.url("imports/logo.png", { expiresIn: "5m" });
  await uploadRouter.files.avatar.head("imports/logo.png");
}

export function serveMount(request: Request, user: Context["user"]): Promise<Response> {
  return uploadRouter.serve(request, {
    context: () => ({ user }),
    authorize: {
      avatar: publicAccess,
      attachments: ({ ctx, claims }) => claims.userId === ctx.user?.id,
    },
  });
}
