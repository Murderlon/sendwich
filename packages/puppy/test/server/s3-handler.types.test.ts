import * as Schema from "effect/Schema";
import type { ClaimedFile, S3Handler, VerifiedUpload } from "puppy/server";
import { s3Handler } from "puppy/server";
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
