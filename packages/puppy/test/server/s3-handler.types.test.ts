import * as Schema from "effect/Schema";
import type {
  ClaimedFile,
  S3Handler,
  S3HandlerOptions,
  Uploaded,
} from "puppy/server";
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
  it("takes options typed with the input and context alone, as a route without onUploaded", () => {
    const options: S3HandlerOptions<undefined, Locals> = {
      authorize: (_batch, { user }) => ({
        key: (file) => `avatars/${user}/${file.name}`,
        owner: user,
      }),
      bucket: {
        credentials: { accessKeyId: "a", secretAccessKey: "b" },
        endpoint: "https://photos.s3.us-east-1.amazonaws.com",
        region: "us-east-1",
      },
      name: "avatars",
      secret: "a test secret that is at least 32 bytes long",
    };

    expectTypeOf(s3Handler(options)).toEqualTypeOf<S3Handler<Locals>>();
  });

  it("reads the context from an annotated parameter and the data from the hook", () => {
    const route = s3Handler({
      authorize: (_batch, { user }: Locals) => ({
        key: (file) => `avatars/${user}/${file.name}`,
        owner: user,
      }),
      bucket: {
        credentials: { accessKeyId: "a", secretAccessKey: "b" },
        endpoint: "https://photos.s3.us-east-1.amazonaws.com",
        region: "us-east-1",
      },
      name: "avatars",
      onUploaded: ({ object }, { user }: Locals) => ({
        key: object.key,
        user,
      }),
      secret: "a test secret that is at least 32 bytes long",
    });

    expectTypeOf(route).toEqualTypeOf<
      S3Handler<Locals, undefined, { key: string; user: string }>
    >();
  });

  it("types each file's meta as undefined on a route without a meta schema", () => {
    const options: S3HandlerOptions<undefined, Locals, string> = {
      authorize: ({ files }) => {
        expectTypeOf(files).toEqualTypeOf<readonly ClaimedFile[]>();

        return { key: (file) => file.relativePath ?? file.name, owner: "u" };
      },
      bucket,
      name: "avatars",
      onUploaded: (uploaded) => {
        expectTypeOf(uploaded).toEqualTypeOf<Uploaded>();

        return uploaded.object.key;
      },
      secret: "a test secret that is at least 32 bytes long",
    };

    expectTypeOf<ClaimedFile>().toEqualTypeOf<{
      readonly name: string;
      readonly size: number;
      readonly type: string;
      readonly relativePath: string | null;
      readonly meta: undefined;
    }>();
    expectTypeOf(s3Handler(options)).toEqualTypeOf<
      S3Handler<Locals, undefined, string>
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
      S3Handler<undefined, undefined, number, { readonly rating: string }>
    >();
  });
});
