import { s3Upload } from "puppy/client";
import type {
  S3Object,
  S3Request,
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
  it("resolves every file to an S3Object, with no meta and no input unless declared", () => {
    expectTypeOf(s3Upload({ sign: () => ({ url }) })).toEqualTypeOf<
      UploadHandle<S3Object, NoMeta, undefined>
    >();
    expectTypeOf<keyof S3Object>().toEqualTypeOf<"key" | "location">();
  });

  it("hands sign one request per S3 operation and the typed context, and takes a value or a Promise back", () => {
    type Sign = S3UploadOptions<Caption, Album>["sign"];

    expectTypeOf<Parameters<Sign>>().toEqualTypeOf<
      [request: S3Request, context: S3UploadContext<Caption, Album>]
    >();
    expectTypeOf<ReturnType<Sign>>().toEqualTypeOf<
      S3SignedRequest | Promise<S3SignedRequest>
    >();
  });

  it("names the key from the context without the signal", () => {
    expectTypeOf<
      Parameters<NonNullable<S3UploadOptions<Caption, Album>["key"]>>
    >().toEqualTypeOf<
      [context: Omit<S3UploadContext<Caption, Album>, "signal">]
    >();
  });

  it("takes httpUpload's restriction options, and requires sign", () => {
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
    // @ts-expect-error -- every upload needs a signed URL.
    expectTypeOf(s3Upload).toBeCallableWith({ maxFiles: 1 });
  });
});
