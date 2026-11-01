import type { S3Handler, S3HandlerOptions } from "puppy/server";
import { s3Handler } from "puppy/server";
import { describe, expectTypeOf, it } from "vitest";

interface Locals {
  readonly user: string;
}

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
});
