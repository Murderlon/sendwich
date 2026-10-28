import * as Schema from "effect/Schema";
import { createPuppy, PuppyError, routeConfig } from "puppy/server";
import type { ErrorData, InferRoute } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { describe, expect, expectTypeOf, it } from "vitest";

import { secret } from "./fixtures.js";

interface Context {
  readonly user: { readonly id: string } | null;
}

declare const at: Date;

declare const maybeCaption: string | undefined;

const p = createPuppy<Context>({
  secret,
  storage: memoryStorage({ publicUrl: "/files" }),
});

const TicketInput = Schema.Struct({ ticketId: Schema.String });

const CaptionMeta = Schema.Struct({
  caption: Schema.optional(Schema.String),
});

const uploadRouter = p.router({
  attachments: p.route({
    accept: {
      "application/pdf": { maxSize: "32MB" },
      "image/*": { maxSize: "8MB" },
    },
    authorize: ({ context, input }) => {
      if (context.user === null) {
        throw new PuppyError("forbidden");
      }

      return { ticketId: input.ticketId, userId: context.user.id };
    },
    input: Schema.toStandardSchemaV1(TicketInput),
    maxFiles: 10,
    meta: Schema.toStandardSchemaV1(CaptionMeta),
    onUploaded: ({ claims, file }) => ({
      attachmentId: `${claims.ticketId}:${file.id}`,
      caption: file.meta.caption ?? null,
    }),
  }),
  avatar: p.route({
    accept: ["image/*"],
    authorize: ({ context }) => {
      if (context.user === null) {
        throw new PuppyError("forbidden", "Sign in to change your avatar");
      }

      return { userId: context.user.id };
    },
    key: ({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`,
    maxFiles: 1,
    maxSize: "4MB",
    onUploaded: ({ file }) => ({ avatarKey: file.key }),
  }),
  publicLogo: p.route({
    accept: ["image/png", "image/svg+xml"],
    authorize: () => ({}),
    maxFiles: 1,
    maxSize: "1MB",
  }),
});

type Routes = NonNullable<(typeof uploadRouter)["$types"]>["routes"];

describe("a router with three routes", () => {
  it("serializes only restriction data in routeConfig", () => {
    expect(routeConfig(uploadRouter)).toStrictEqual({
      attachments: {
        accept: [
          { maxSize: 32_000_000, pattern: "application/pdf" },
          { maxSize: 8_000_000, pattern: "image/*" },
        ],
        inputRequired: true,
        maxFiles: 10,
      },
      avatar: {
        accept: [{ maxSize: 4_000_000, pattern: "image/*" }],
        inputRequired: false,
        maxFiles: 1,
      },
      publicLogo: {
        accept: [
          { maxSize: 1_000_000, pattern: "image/png" },
          { maxSize: 1_000_000, pattern: "image/svg+xml" },
        ],
        inputRequired: false,
        maxFiles: 1,
      },
    });
  });

  it("infers claims, input, meta and results per route", () => {
    expectTypeOf<Routes["avatar"]["claims"]>().toEqualTypeOf<{
      userId: string;
    }>();
    expectTypeOf<Routes["avatar"]["result"]>().toEqualTypeOf<{
      avatarKey: string;
    }>();
    expectTypeOf<Routes["attachments"]["inputIn"]>().toEqualTypeOf<{
      readonly ticketId: string;
    }>();
    expectTypeOf<Routes["attachments"]["metaOut"]>().toEqualTypeOf<{
      readonly caption?: string | undefined;
    }>();
    expectTypeOf<Routes["attachments"]["result"]>().toEqualTypeOf<{
      attachmentId: string;
      caption: string | null;
    }>();
    expectTypeOf<Routes["publicLogo"]["claims"]>().not.toBeUnknown();
    expectTypeOf<keyof Routes["publicLogo"]["claims"]>().toBeNever();
    expectTypeOf<Routes["publicLogo"]["result"]>().toEqualTypeOf<null>();
  });
});

describe("formatError", () => {
  it("defaults the error data to the message", () => {
    expectTypeOf<ErrorData>().toEqualTypeOf<{ readonly message: string }>();
  });

  it("must return the registered error data", () => {
    createPuppy<Context>({
      formatError: ({ error }) => ({ message: error.message }),
      secret,
      storage: memoryStorage(),
    });

    createPuppy<Context>({
      // @ts-expect-error -- formatError must return ErrorData, which has a message.
      formatError: ({ error }) => ({ field: error.field ?? null }),
      secret,
      storage: memoryStorage(),
    });
  });
});

describe("route types", () => {
  it("rejects a route without authorize", () => {
    expect(() =>
      // @ts-expect-error -- A route needs authorize, such as authorize: () => ({}) for a public upload.
      p.route({ accept: ["image/png"] })
    ).toThrow("puppy route options are not valid:");
  });

  it("carries claims into key, read, onUploaded and onError", () => {
    const route = p.route({
      accept: ["image/png"],
      authorize: ({ context }) => ({ userId: context.user?.id ?? "anonymous" }),
      key: ({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();

        return `${claims.userId}.png`;
      },
      onError: ({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();
      },
      onUploaded: ({ claims }) => ({ owner: claims.userId }),
      read: ({ claims, context }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();
        expectTypeOf(context).toEqualTypeOf<Context>();

        return context.user?.id === claims.userId;
      },
    });

    expectTypeOf<InferRoute<typeof route>["claims"]>().toEqualTypeOf<{
      userId: string;
    }>();
    expectTypeOf<InferRoute<typeof route>["result"]>().toEqualTypeOf<{
      owner: string;
    }>();
  });

  it("infers the claims an async authorize resolves to", () => {
    const route = p.route({
      accept: ["image/png"],
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this authorize resolves its claims the way an async one would
      authorize: () => Promise.resolve({ userId: "u1" }),
      key: ({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();

        return `${claims.userId}.png`;
      },
    });

    expectTypeOf<InferRoute<typeof route>["claims"]>().toEqualTypeOf<{
      userId: string;
    }>();
  });

  it("rejects a Date in claims and results", () => {
    p.route({
      accept: ["image/png"],
      // @ts-expect-error -- Date claims cannot be signed as JSON.
      authorize: () => ({ at }),
    });

    p.route({
      accept: ["image/png"],
      authorize: () => ({ userId: "u1" }),
      // @ts-expect-error -- Date results cannot cross the wire as JSON.
      onUploaded: () => ({ at }),
    });

    p.route({
      accept: ["image/png"],
      authorize: () => ({ userId: "u1" }),
      // @ts-expect-error -- A key whose value may be undefined is not JSON; make the key optional instead.
      onUploaded: () => ({ caption: maybeCaption }),
    });

    p.route({
      accept: ["application/pdf"],
      authorize: () => ({}),
      // @ts-expect-error -- Schema output must be JSON-safe before it enters a token.
      input: Schema.toStandardSchemaV1(Schema.Date),
    });
  });

  it("turns a void result into null", () => {
    const route = p.route({
      accept: ["image/png"],
      authorize: () => ({}),
      onUploaded: () => {},
    });

    expectTypeOf<InferRoute<typeof route>["result"]>().toEqualTypeOf<null>();
  });

  it("keeps the session context out of hooks after authorize", () => {
    p.route({
      accept: ["image/png"],
      authorize: ({ context }) => ({ signedIn: context.user !== null }),
      onUploaded: (args) => {
        expectTypeOf(args).not.toHaveProperty("context");
      },
    });
  });

  it("types hooks with the schema output and the client with its input", () => {
    const route = p.route({
      accept: ["application/pdf"],
      authorize: ({ input }) => ({ ticketId: input.ticketId }),
      input: Schema.toStandardSchemaV1(Schema.fromJsonString(TicketInput)),
    });

    expectTypeOf<InferRoute<typeof route>["inputIn"]>().toEqualTypeOf<string>();
    expectTypeOf<InferRoute<typeof route>["inputOut"]>().toEqualTypeOf<{
      readonly ticketId: string;
    }>();
  });
});
