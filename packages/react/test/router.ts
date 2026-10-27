import * as Schema from "effect/Schema";
import { createPuppy } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

export interface ServerLog {
  readonly inputs: readonly unknown[];
  readonly captions: readonly (string | null)[];
  readonly abortedPuts: number;
  readonly puts: number;
}

export const testServer = () => {
  const log = {
    abortedPuts: 0,
    captions: new Array<string | null>(),
    inputs: new Array<unknown>(),
    puts: 0,
  };

  const faults = { failPuts: 0, holdPuts: false };

  const p = createPuppy()({
    secret: "the-react-binding-test-secret-of-at-least-32-bytes",
    storage: memoryStorage(),
  });

  const router = p.router({
    attachments: p
      .route({
        accept: {
          "application/pdf": { maxSize: "1MB" },
          "image/*": { maxSize: "1MB" },
        },
        fileMeta: Schema.toStandardSchemaV1(
          Schema.Struct({ caption: Schema.optional(Schema.String) })
        ),
        input: Schema.toStandardSchemaV1(
          Schema.Struct({ ticketId: Schema.String })
        ),
        maxFiles: 10,
      })
      .authorize(({ input }) => {
        log.inputs.push(input);

        return { ticketId: input.ticketId };
      })
      .onUploaded(({ file }) => {
        log.captions.push(file.meta.caption ?? null);

        return { key: file.key };
      }),
    avatar: p
      .route({ accept: ["image/png"], maxFiles: 1, maxSize: "1MB" })
      .authorize(() => ({ userId: "test-user" }))
      .onUploaded(({ file }) => ({ key: file.key })),
  });

  return { faults, log, router };
};

export type UploadRouter = ReturnType<typeof testServer>["router"];
