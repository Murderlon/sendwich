import { s3Upload } from "puppy/client";
import type {
  S3EndpointObject,
  S3Object,
  S3Request,
  S3SignOptions,
  S3UploadContext,
  S3UploadOptions,
  S3SignedRequest,
  UploadHandle,
} from "puppy/client";
import { describe, expectTypeOf, it } from "vitest";

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

type NoMeta = Readonly<Record<string, never>>;

const url = "https://photos.s3.us-east-1.amazonaws.com/a.png?X-Amz-Signature=s";

describe("s3Upload", () => {
  it("resolves each file signed with sign to its key alone, with no meta and no input unless declared", () => {
    expectTypeOf(s3Upload({ sign: () => ({ url }) })).toEqualTypeOf<
      UploadHandle<S3Object, NoMeta, undefined>
    >();
    expectTypeOf<S3Object>().toEqualTypeOf<{ readonly key: string }>();
  });

  it("resolves each file uploaded through an endpoint to its key and the token verify takes", () => {
    expectTypeOf(s3Upload({ endpoint: "/api/uploads/avatar" })).toEqualTypeOf<
      UploadHandle<S3EndpointObject, NoMeta, undefined>
    >();
    expectTypeOf<S3EndpointObject>().toEqualTypeOf<{
      readonly key: string;
      readonly token: string;
    }>();
  });

  it("resolves options typed as either mode to the key both modes answer", () => {
    const either = (options: S3UploadOptions<Caption, Album>) =>
      s3Upload(options);

    expectTypeOf(either).returns.toEqualTypeOf<
      UploadHandle<S3Object, Caption, Album>
    >();
  });

  it("hands sign one request per S3 operation and the typed context, and takes a value or a Promise back", () => {
    type Sign = S3SignOptions<Caption, Album>["sign"];

    expectTypeOf<Parameters<Sign>>().toEqualTypeOf<
      [request: S3Request, context: S3UploadContext<Caption, Album>]
    >();
    expectTypeOf<ReturnType<Sign>>().toEqualTypeOf<
      S3SignedRequest | Promise<S3SignedRequest>
    >();
  });

  it("names the key from the context without the signal", () => {
    expectTypeOf<
      Parameters<NonNullable<S3SignOptions<Caption, Album>["key"]>>
    >().toEqualTypeOf<
      [context: Omit<S3UploadContext<Caption, Album>, "signal">]
    >();
  });

  it("takes httpUpload's restriction options, and requires sign or endpoint", () => {
    expectTypeOf(s3Upload).toBeCallableWith({
      accept: ["image/*"],
      maxFiles: 10,
      maxSize: "10MB",
      messages: { size: () => "too big" },
      multipart: (file: File) => file.size > 1_000_000,
      sign: () => ({ url }),
      timeout: 30_000,
    });
    expectTypeOf(s3Upload).toBeCallableWith({
      multipart: true,
      sign: () => ({ url }),
    });
    expectTypeOf(s3Upload).toBeCallableWith({
      accept: ["image/*"],
      endpoint: "/api/uploads/avatar",
      maxSize: "4MB",
    });
    // @ts-expect-error -- every upload needs a signed URL.
    expectTypeOf(s3Upload).toBeCallableWith({ maxFiles: 1 });
    // @ts-expect-error -- the s3Handler route signs, so sign does not go with endpoint.
    expectTypeOf(s3Upload).toBeCallableWith({
      endpoint: "/api",
      sign: () => ({ url }),
    });
    // @ts-expect-error -- the s3Handler route names the key, so key does not go with endpoint.
    expectTypeOf(s3Upload).toBeCallableWith({
      endpoint: "/api",
      key: () => "a",
    });
  });
});
