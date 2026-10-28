import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createPuppy } from "puppy/server";
import type { PutOptions, Storage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";

const say = (line: string) => {
  process.stdout.write(`puppy ${line}\n`);
};

const inner = memoryStorage();

const failures = { flaky: 0 };

const storage = {
  ...inner,
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and put only hands Effect.runPromise's or the inner storage's Promise to the router
  put: (key: string, body: ReadableStream<Uint8Array>, options: PutOptions) => {
    if (
      !key.startsWith(".puppy/") &&
      key.includes("flaky") &&
      failures.flaky < 3
    ) {
      failures.flaky += 1;
      say(`failing PUT ${failures.flaky} of 3 for ${key}`);

      return Effect.runPromise(
        Effect.die(new Error(`planted failure for ${key}`))
      );
    }

    return inner.put(key, body, options);
  },
} satisfies Storage;

const p = createPuppy({
  secret: "the-vue-playground-secret-of-at-least-32-bytes",
  storage,
});

export const uploadRouter = p.router({
  attachments: p.route({
    accept: {
      "application/pdf": { maxSize: "100MB" },
      "image/*": { maxSize: "100MB" },
    },
    authorize: ({ input }) => ({ ticketId: input.ticketId }),
    input: Schema.toStandardSchemaV1(
      Schema.Struct({ ticketId: Schema.String })
    ),
    key: ({ file }) => `${file.id}-${file.name}`,
    maxFiles: 10,
    meta: Schema.toStandardSchemaV1(
      Schema.Struct({ caption: Schema.optional(Schema.String) })
    ),
    onUploaded: ({ claims, file }) => {
      say(
        `uploaded attachments ${file.name} ticket=${claims.ticketId} caption=${file.meta.caption ?? "none"}`
      );

      return { ticketId: claims.ticketId };
    },
  }),
  avatar: p.route({
    accept: ["image/*"],
    authorize: () => ({ userId: "playground-user" }),
    maxFiles: 1,
    maxSize: "4MB",
    onUploaded: ({ file }) => {
      say(`uploaded avatar ${file.name}`);

      return { avatarKey: file.key };
    },
  }),
});

export type UploadRouter = typeof uploadRouter;
