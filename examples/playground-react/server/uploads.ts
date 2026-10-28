import * as Schema from "effect/Schema";
import { createPuppy } from "puppy/server";
import { fsStorage } from "puppy/storage/fs";

const p = createPuppy({
  secret: "the-react-playground-secret-of-at-least-32-bytes",
  storage: fsStorage({ directory: ".puppy-uploads", publicUrl: "/files" }),
});

export const uploadRouter = p.router({
  attachments: p.route({
    accept: {
      "application/pdf": { maxSize: "100MB" },
      "image/*": { maxSize: "8MB" },
    },
    authorize: ({ input }) => ({ ticketId: input.ticketId }),
    input: Schema.toStandardSchemaV1(
      Schema.Struct({ ticketId: Schema.String })
    ),
    maxFiles: 10,
    meta: Schema.toStandardSchemaV1(
      Schema.Struct({ caption: Schema.optional(Schema.String) })
    ),
    onUploaded: ({ claims, file }) => {
      const caption = file.meta.caption ?? null;

      process.stdout.write(
        `onUploaded attachments ticket=${claims.ticketId} name=${file.name} caption=${JSON.stringify(caption)}\n`
      );

      return { caption };
    },
  }),
  avatar: p.route({
    accept: ["image/*"],
    authorize: () => ({ userId: "playground-user" }),
    maxFiles: 1,
    maxSize: "4MB",
    read: "public",
  }),
});

export type UploadRouter = typeof uploadRouter;
