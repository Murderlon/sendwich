import * as Schema from "effect/Schema";
import { createPuppy } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

const p = createPuppy<null>()({
  secret: "the-svelte-playground-secret-of-32-bytes",
  storage: memoryStorage(),
});

export const uploadRouter = p.router({
  attachments: p
    .route({
      accept: {
        "application/pdf": { maxSize: "300MB" },
        "image/*": { maxSize: "8MB" },
      },
      fileMeta: Schema.toStandardSchemaV1(
        Schema.Struct({ caption: Schema.optional(Schema.String) })
      ),
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ ticketId: Schema.String })
      ),
      maxFiles: 10,
    })
    .authorize(({ input }) => ({ ticketId: input.ticketId }))
    .onUploaded(({ claims, file }) => ({
      caption: file.meta.caption ?? null,
      ticketId: claims.ticketId,
    })),
});

export type UploadRouter = typeof uploadRouter;
