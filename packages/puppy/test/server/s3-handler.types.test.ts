// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test checks the adapter's listener against node:http's own types
import type { IncomingMessage, RequestListener } from "node:http";

import * as Schema from "effect/Schema";
import type { S3RouteResult } from "puppy/client";
import type {
  ClaimedFile,
  S3Handler,
  S3HandlerOptions,
  VerifiedUpload,
} from "puppy/server";
import { s3Handler, toNodeHandler } from "puppy/server";
import { describe, expectTypeOf, it } from "vitest";

interface Locals {
  readonly user: string;
}

const bucket = {
  credentials: { accessKeyId: "a", secretAccessKey: "b" },
  endpoint: "https://photos.s3.us-east-1.amazonaws.com",
  region: "us-east-1",
};

describe("s3Handler", () => {
  it("reads the context from an annotated parameter and the data from the hook, and types meta as undefined without a meta schema", () => {
    const route = s3Handler({
      authorize: (_batch, { user }: Locals) => ({
        key: (file) => {
          expectTypeOf(file.meta).toEqualTypeOf<undefined>();

          return `avatars/${user}/${file.name}`;
        },
        owner: user,
      }),
      bucket,
      name: "avatars",
      onUploaded: ({ meta, object }, { user }: Locals) => {
        expectTypeOf(meta).toEqualTypeOf<undefined>();

        return { key: object.key, user };
      },
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf(route).toEqualTypeOf<
      S3Handler<Locals, undefined, { key: string; user: string }>
    >();
  });

  it("gives authorize, key and onUploaded the meta schema's output, and carries what the browser sends on the route", () => {
    const route = s3Handler({
      authorize: ({ files }) => {
        expectTypeOf(files).toEqualTypeOf<
          readonly ClaimedFile<{ readonly rating: number }>[]
        >();

        return {
          key: (file) => {
            expectTypeOf(file.meta).toEqualTypeOf<{
              readonly rating: number;
            }>();

            return `rated/${file.meta.rating}/${file.name}`;
          },
          owner: "u",
        };
      },
      bucket,
      meta: Schema.toStandardSchemaV1(
        Schema.Struct({ rating: Schema.NumberFromString })
      ),
      name: "rated",
      onUploaded: ({ meta }) => {
        expectTypeOf(meta).toEqualTypeOf<{ readonly rating: number }>();

        return meta.rating;
      },
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf(route).toEqualTypeOf<
      S3Handler<
        undefined,
        undefined,
        number,
        { readonly rating: string },
        { readonly rating: number }
      >
    >();
  });
});

declare const maybeSecret: string | undefined;

describe("s3Handler's type errors", () => {
  it("reports a secret that may be undefined on secret alone, and not again on onUploaded", () => {
    expectTypeOf(() =>
      s3Handler({
        authorize: () => ({ key: (file) => file.name, owner: "u" }),
        bucket,
        name: "avatars",
        onUploaded: ({ object }) => ({ key: object.key }),
        // @ts-expect-error -- secret must be a string, and the call reports no other error.
        secret: maybeSecret,
      })
    ).toBeFunction();
  });

  it("types what onUploaded answers as unknown when the type arguments name the context and leave the data out", () => {
    const route = s3Handler<undefined, Locals>({
      authorize: (_batch, { user }) => ({
        key: (file) => file.name,
        owner: user,
      }),
      bucket,
      name: "avatars",
      onUploaded: ({ object }) => Promise.resolve({ id: object.key }),
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf<S3RouteResult<typeof route>>().toEqualTypeOf<unknown>();
  });

  it("refuses an onUploaded that answers data on options typed without the data", () => {
    const options: S3HandlerOptions<undefined, unknown> = {
      authorize: () => ({ key: (file) => file.name, owner: "u" }),
      bucket,
      name: "avatars",
      // @ts-expect-error -- the options type names no data, so the hook may answer none.
      onUploaded: ({ object }) => Promise.resolve({ id: object.key }),
      secret: "a test secret that is at least 32 bytes long",
    };

    expectTypeOf(s3Handler(options)).toEqualTypeOf<S3Handler<unknown>>();
  });
});

describe("verify", () => {
  it("answers the meta schema's output as meta, so a save action reads it without a cast", () => {
    const avatars = s3Handler({
      authorize: () => ({ key: (file) => file.name, owner: "u" }),
      bucket,
      meta: Schema.toStandardSchemaV1(
        Schema.Struct({
          caption: Schema.String,
          rating: Schema.FiniteFromString,
        })
      ),
      name: "avatars",
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf(avatars.verify).returns.resolves.toEqualTypeOf<
      VerifiedUpload<{ readonly caption: string; readonly rating: number }>
    >();
  });

  it("answers meta as undefined on a route without a meta schema", () => {
    const attachments = s3Handler({
      authorize: () => ({ key: (file) => file.name, owner: "u" }),
      bucket,
      name: "attachments",
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf(attachments.verify).returns.resolves.toEqualTypeOf<{
      readonly key: string;
      readonly size: number;
      readonly type: string;
      readonly meta: undefined;
    }>();
  });
});

describe("toNodeHandler", () => {
  const open = s3Handler({
    authorize: () => ({ key: (file) => file.name, owner: "u" }),
    bucket,
    name: "open",
    secret: "a test secret that is at least 32 bytes long",
  });

  const signedIn = s3Handler({
    authorize: (_batch, { user }: Locals) => ({
      key: (file) => file.name,
      owner: user,
    }),
    bucket,
    name: "signed-in",
    secret: "a test secret that is at least 32 bytes long",
  });

  it("returns a node:http request listener", () => {
    expectTypeOf(toNodeHandler(open)).toExtend<RequestListener>();
    expectTypeOf(
      toNodeHandler(signedIn, {
        context: (incoming: IncomingMessage) => ({
          user: String(incoming.headers["x-user"]),
        }),
      })
    ).toExtend<RequestListener>();
  });

  it("requires a context for a route whose context is required, of the route's type", () => {
    // @ts-expect-error -- the route's authorize reads the user, so the adapter must say where it comes from.
    expectTypeOf(() => toNodeHandler(signedIn)).toBeFunction();
    expectTypeOf(() =>
      // @ts-expect-error -- the context must be the route's Locals.
      toNodeHandler(signedIn, { context: () => ({ name: "u" }) })
    ).toBeFunction();
  });
});
