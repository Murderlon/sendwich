import { httpUpload } from "puppy/client";
import type {
  CompletedFile,
  FailedFile,
  UploadError,
  UploadHandle,
  Uploader,
  UploadResult,
} from "puppy/client";
import type { ErrorData } from "puppy/server";
import { describe, expectTypeOf, it } from "vitest";

interface Photo {
  readonly id: string;
}

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

type NoMeta = Readonly<Record<string, never>>;

type DataOf<Error> = Extract<Error, { readonly data: unknown }>["data"];

declare const verified: UploadHandle<Photo, Caption, undefined, "verified">;

declare const unverified: UploadHandle<Photo, Caption, undefined, "unverified">;

declare const albums: UploadHandle<Photo, Caption, Album, "unverified">;

const url = "https://api.example.com/photos";

describe("proof", () => {
  it("gives a verified file a string key and ref and the app's ErrorData", () => {
    expectTypeOf<
      CompletedFile<Photo, Caption>["key"]
    >().toEqualTypeOf<string>();
    expectTypeOf<
      CompletedFile<Photo, Caption>["ref"]
    >().toEqualTypeOf<string>();
    expectTypeOf<DataOf<UploadError>>().toEqualTypeOf<ErrorData>();
  });

  it("gives an unverified file null identity and unknown error data, through the uploader and the one-shot result", () => {
    type Options = NonNullable<Parameters<typeof unverified.uploader>[0]>;

    type Completed = Parameters<NonNullable<Options["onFileComplete"]>>[0];

    expectTypeOf<Completed["key"]>().toEqualTypeOf<null>();
    expectTypeOf<Completed["ref"]>().toEqualTypeOf<null>();
    expectTypeOf<Completed["url"]>().toEqualTypeOf<null>();
    expectTypeOf<
      DataOf<FailedFile<Caption, "unverified">["error"]>
    >().toBeUnknown();
    expectTypeOf<ReturnType<typeof unverified.uploader>>().toEqualTypeOf<
      Uploader<Photo, Caption, "unverified">
    >();
    expectTypeOf<ReturnType<typeof unverified.upload>>().toEqualTypeOf<
      Promise<UploadResult<Photo, Caption, "unverified">>
    >();
  });

  it("takes a config option only on a verified uploader", () => {
    const config = { accept: [], inputRequired: false, maxFiles: 1 };

    expectTypeOf<typeof verified.uploader>().toBeCallableWith({ config });
    // @ts-expect-error -- a standalone handle declares its restrictions itself, so its uploader takes no config.
    expectTypeOf<typeof unverified.uploader>().toBeCallableWith({ config });
  });
});

describe("required input", () => {
  it("keeps the options argument and its input property required", () => {
    expectTypeOf<(typeof albums)["uploader"]>().toBeCallableWith({
      input: () => ({ albumId: "a1" }),
    });
    // @ts-expect-error -- the handle's input is required, so the options argument is too.
    expectTypeOf<(typeof albums)["uploader"]>().toBeCallableWith();
    // @ts-expect-error -- the handle's input is required, so options must carry it.
    expectTypeOf<(typeof albums)["uploader"]>().toBeCallableWith({
      autoUpload: true,
    });
    // @ts-expect-error -- the handle's input is required on one-shot uploads too.
    expectTypeOf<(typeof albums)["upload"]>().toBeCallableWith([]);
    expectTypeOf<(typeof unverified)["upload"]>().toBeCallableWith([]);
  });
});

describe("httpUpload", () => {
  it("infers the result from result, and is unknown without it", () => {
    expectTypeOf(
      httpUpload({
        result: (response: Response) => response.headers.get("location"),
        url,
      })
    ).toEqualTypeOf<
      UploadHandle<string | null, NoMeta, undefined, "unverified">
    >();
    expectTypeOf(httpUpload({ url })).toEqualTypeOf<
      UploadHandle<unknown, NoMeta, undefined, "unverified">
    >();
  });

  it("requires result for a declared result, and rejects field and fields on a raw body", () => {
    // @ts-expect-error -- a declared Result needs the result option that reads it.
    expectTypeOf(httpUpload<Photo, Caption, Album>).toBeCallableWith({ url });
    // @ts-expect-error -- a raw body has no form fields.
    expectTypeOf(httpUpload).toBeCallableWith({
      body: "raw",
      fields: () => ({}),
      url,
    });
    // @ts-expect-error -- a raw body has no file field.
    expectTypeOf(httpUpload).toBeCallableWith({
      body: "raw",
      field: "upload",
      url,
    });
  });
});
