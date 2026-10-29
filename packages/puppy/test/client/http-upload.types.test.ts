import { httpUpload } from "puppy/client";
import type {
  CompletedFile,
  FailedFile,
  UploadError,
  UploadHandle,
  Uploader,
  UploadResult,
} from "puppy/client";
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

declare const photos: UploadHandle<Photo, Caption, undefined>;

declare const albums: UploadHandle<Photo, Caption, Album>;

const url = "https://api.example.com/photos";

describe("httpUpload's handle", () => {
  it("types a completed file by its result alone, and refusal data as unknown, through the uploader and the one-shot result", () => {
    type Options = NonNullable<Parameters<typeof photos.uploader>[0]>;

    type Completed = Parameters<NonNullable<Options["onFileComplete"]>>[0];

    expectTypeOf<Completed>().toEqualTypeOf<CompletedFile<Photo, Caption>>();
    expectTypeOf<keyof Completed>().toEqualTypeOf<
      | "id"
      | "meta"
      | "name"
      | "preview"
      | "relativePath"
      | "result"
      | "size"
      | "status"
      | "type"
    >();
    expectTypeOf<Completed["result"]>().toEqualTypeOf<Photo>();
    expectTypeOf<DataOf<UploadError>>().toBeUnknown();
    expectTypeOf<FailedFile<Caption>["error"]>().toEqualTypeOf<UploadError>();
    expectTypeOf<ReturnType<typeof photos.uploader>>().toEqualTypeOf<
      Uploader<Photo, Caption>
    >();
    expectTypeOf<ReturnType<typeof photos.upload>>().toEqualTypeOf<
      Promise<UploadResult<Photo, Caption>>
    >();
  });

  it("keeps the options argument and its input property required when the handle takes input", () => {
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
    expectTypeOf<(typeof photos)["upload"]>().toBeCallableWith([]);
  });
});

describe("httpUpload", () => {
  it("infers the result from result, and is unknown without it", () => {
    expectTypeOf(
      httpUpload({
        result: (response: Response) => response.headers.get("location"),
        url,
      })
    ).toEqualTypeOf<UploadHandle<string | null, NoMeta, undefined>>();
    expectTypeOf(httpUpload({ url })).toEqualTypeOf<
      UploadHandle<unknown, NoMeta, undefined>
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
