import * as Schema from "effect/Schema";
import {
  createPuppy,
  PuppyError,
  publicAccess,
  routeConfig,
} from "puppy/server";
import type { InferRoute } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { describe, expect, expectTypeOf, it } from "vitest";

import type { DefaultErrorData } from "#protocol";

interface Context {
  readonly user: { readonly id: string } | null;
}

declare const at: Date;

declare const maybeCaption: string | undefined;

const secret = "a-test-secret-of-at-least-32-bytes";

const p = createPuppy<Context>()({
  formatError: ({ error }) => ({
    field: error.field ?? null,
    message: error.message,
  }),
  secret,
  storage: memoryStorage(),
});

const TicketInput = Schema.Struct({ ticketId: Schema.String });

const CaptionMeta = Schema.Struct({
  caption: Schema.optional(Schema.String),
});

const uploadRouter = p.router({
  attachments: p
    .route({
      accept: {
        "application/pdf": { maxSize: "32MB" },
        "image/*": { maxSize: "8MB" },
      },
      fileMeta: Schema.toStandardSchemaV1(CaptionMeta),
      input: Schema.toStandardSchemaV1(TicketInput),
      maxFiles: 10,
    })
    .authorize(({ ctx, input }) => {
      if (ctx.user === null) {
        throw new PuppyError("forbidden");
      }

      return { ticketId: input.ticketId, userId: ctx.user.id };
    })
    .onUploaded(({ claims, file }) => ({
      attachmentId: `${claims.ticketId}:${file.id}`,
      caption: file.meta.caption ?? null,
    })),
  avatar: p
    .route({ accept: ["image/*"], maxFiles: 1, maxSize: "4MB" })
    .authorize(({ ctx }) => {
      if (ctx.user === null) {
        throw new PuppyError("forbidden", "Sign in to change your avatar");
      }

      return { userId: ctx.user.id };
    })
    .key(({ claims, file }) => `avatars/${claims.userId}/${file.id}${file.ext}`)
    .onUploaded(({ file }) => ({ avatarKey: file.key })),
  publicLogo: p
    .route({
      accept: ["image/png", "image/svg+xml"],
      maxFiles: 1,
      maxSize: "1MB",
    })
    .authorize(publicAccess),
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
    expectTypeOf<Routes["publicLogo"]["claims"]>().toEqualTypeOf<
      Readonly<Record<string, never>>
    >();
    expectTypeOf<Routes["publicLogo"]["result"]>().toEqualTypeOf<null>();
  });

  it("infers the formatError data, and defaults it to the message", () => {
    expectTypeOf<
      NonNullable<(typeof uploadRouter)["$types"]>["errorData"]
    >().toEqualTypeOf<{ field: string | null; message: string }>();

    const plain = createPuppy<Context>()({ secret, storage: memoryStorage() });
    const plainRouter = plain.router({});

    expectTypeOf<
      NonNullable<(typeof plainRouter)["$types"]>["errorData"]
    >().toEqualTypeOf<DefaultErrorData>();
  });
});

describe("staged route types", () => {
  const beforeAuthorize = p.route({ accept: ["image/png"] });

  it("rejects a route without authorize at the router", () => {
    expect(() =>
      // @ts-expect-error -- A route without authorize cannot enter the router.
      p.router({ unsafe: beforeAuthorize })
    ).toThrow(
      'Route "unsafe" has no authorize stage. Add .authorize(...) to check the user, or .authorize(publicAccess) for a public route.'
    );
  });

  it("carries claims into every later stage in any order", () => {
    const authorized = beforeAuthorize.authorize(({ ctx }) => ({
      userId: ctx.user?.id ?? "anonymous",
    }));

    const keyFirst = authorized
      .key(({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();

        return `${claims.userId}.png`;
      })
      .onError(({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();
      })
      .onUploaded(({ claims }) => ({ owner: claims.userId }));

    const uploadedFirst = authorized
      .onUploaded(({ claims }) => ({ owner: claims.userId }))
      .onError(({ claims }) => {
        expectTypeOf(claims).toEqualTypeOf<{ userId: string }>();
      })
      .key(({ claims }) => `${claims.userId}.png`);

    expectTypeOf<InferRoute<typeof keyFirst>>().toEqualTypeOf<
      InferRoute<typeof uploadedFirst>
    >();
    expectTypeOf<InferRoute<typeof keyFirst>["claims"]>().toEqualTypeOf<{
      userId: string;
    }>();
    expectTypeOf<InferRoute<typeof keyFirst>["result"]>().toEqualTypeOf<{
      owner: string;
    }>();
  });

  it("rejects a Date in claims and results", () => {
    // @ts-expect-error -- Date claims cannot be signed as JSON.
    beforeAuthorize.authorize(() => ({ at }));

    const route = beforeAuthorize.authorize(() => ({ userId: "u1" }));

    // @ts-expect-error -- Date results cannot cross the wire as JSON.
    route.onUploaded(() => ({ at }));

    // @ts-expect-error -- A key whose value may be undefined is not JSON; make the key optional instead.
    route.onUploaded(() => ({ caption: maybeCaption }));

    p.route({
      accept: ["application/pdf"],
      // @ts-expect-error -- Schema output must be JSON-safe before it enters a token.
      input: Schema.toStandardSchemaV1(Schema.Date),
    });
  });

  it("turns a void result into null", () => {
    const route = beforeAuthorize.authorize(publicAccess).onUploaded(() => {});

    expectTypeOf<InferRoute<typeof route>["result"]>().toEqualTypeOf<null>();
  });

  it("keeps the session context out of hooks after authorize", () => {
    const route = beforeAuthorize.authorize(({ ctx }) => ({
      signedIn: ctx.user !== null,
    }));

    expectTypeOf<
      Parameters<Parameters<typeof route.onUploaded>[0]>[0]
    >().not.toHaveProperty("ctx");
  });

  it("types hooks with the schema output and the client with its input", () => {
    const route = p
      .route({
        accept: ["application/pdf"],
        input: Schema.toStandardSchemaV1(Schema.fromJsonString(TicketInput)),
      })
      .authorize(({ input }) => ({ ticketId: input.ticketId }));

    expectTypeOf<InferRoute<typeof route>["inputIn"]>().toEqualTypeOf<string>();
    expectTypeOf<InferRoute<typeof route>["inputOut"]>().toEqualTypeOf<{
      readonly ticketId: string;
    }>();
  });
});
