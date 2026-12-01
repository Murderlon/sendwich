import { httpUpload } from "sendwich/client";
import type {
  BatchUploadResult,
  CompletedFile,
  FailedFile,
  NoMeta,
  SavedFile,
  SavedFileOf,
  UploadError,
  UploadFile,
  UploadHandle,
  Uploader,
  UploadResult,
} from "sendwich/client";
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

type DataOf<Error> = Extract<Error, { readonly data: unknown }>["data"];

declare const photos: UploadHandle<Photo, Caption, undefined>;

declare const albums: UploadHandle<Photo, Caption, Album>;

const url = "https://api.example.com/photos";

describe("httpUpload's handle", () => {
  it("types a completed file by its result alone, and refusal data as unknown, through the uploader and the one-shot result", () => {
    type Options = Exclude<
      NonNullable<Parameters<typeof photos.uploader>[0]>,
      () => void
    >;

    type Completed = Parameters<NonNullable<Options["onFileComplete"]>>[0];

    expectTypeOf<Completed>().toEqualTypeOf<CompletedFile<Photo, Caption>>();
    expectTypeOf<Completed["result"]>().toEqualTypeOf<Photo>();
    expectTypeOf<DataOf<UploadError>>().toBeUnknown();
    expectTypeOf<FailedFile<Caption>["error"]>().toEqualTypeOf<UploadError>();
    expectTypeOf<ReturnType<typeof photos.uploader>>().toEqualTypeOf<
      Uploader<Photo, Caption>
    >();
    expectTypeOf<ReturnType<typeof photos.upload>>().toEqualTypeOf<
      Promise<BatchUploadResult<Photo, Caption>>
    >();
    expectTypeOf<
      ReturnType<ReturnType<typeof photos.uploader>["upload"]>
    >().toEqualTypeOf<Promise<UploadResult<Photo, Caption>>>();
    expectTypeOf<
      BatchUploadResult<Photo, Caption>["completed"][number]
    >().toEqualTypeOf<
      CompletedFile<Photo, Caption> & { readonly file: File }
    >();
  });

  it("narrows editable to false for a queued or uploading file and to true for a file that is not in flight", () => {
    type Editable<Status> = Extract<
      UploadFile<Photo, Caption>,
      { readonly status: Status }
    >["editable"];

    expectTypeOf<Editable<"uploading">>().toEqualTypeOf<false>();
    expectTypeOf<
      Editable<"canceled" | "paused" | "complete" | "failed">
    >().toEqualTypeOf<true>();
    expectTypeOf<
      Editable<"idle" | "preparing" | "queued">
    >().toEqualTypeOf<boolean>();
  });

  it("names a saved file of a handle by the handle alone, whether or not it takes input", () => {
    expectTypeOf<SavedFileOf<typeof photos>>().toEqualTypeOf<
      SavedFile<Photo, Caption>
    >();
    expectTypeOf<SavedFileOf<typeof albums>>().toEqualTypeOf<
      SavedFile<Photo, Caption>
    >();
    expectTypeOf<
      SavedFileOf<ReturnType<typeof httpUpload<Photo>>>
    >().toEqualTypeOf<SavedFile<Photo, NoMeta>>();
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
  it("types the result as what the caller states, and as unknown otherwise", () => {
    expectTypeOf(httpUpload({ url })).toEqualTypeOf<
      UploadHandle<unknown, NoMeta, undefined>
    >();
    expectTypeOf(httpUpload<Photo>({ url })).toEqualTypeOf<
      UploadHandle<Photo, NoMeta, undefined>
    >();
    expectTypeOf(httpUpload<Photo, Caption, Album>({ url })).toEqualTypeOf<
      UploadHandle<Photo, Caption, Album>
    >();
  });

  it("takes a url per file and fields that answer a promise, both from the file's context", () => {
    expectTypeOf(httpUpload<Photo, Caption, Album>).toBeCallableWith({
      fields: ({ input, meta }) =>
        Promise.resolve({
          albumId: input.albumId,
          caption: meta.caption ?? "",
        }),
      url: ({ file, input }) =>
        Promise.resolve(`${url}/${input.albumId}/${file.name}`),
    });
    expectTypeOf(httpUpload<Photo, Caption, Album>).toBeCallableWith({
      url: ({ file }) => `${url}/${file.name}`,
    });
    // @ts-expect-error -- a url callback answers a string.
    expectTypeOf(httpUpload).toBeCallableWith({ url: () => new URL(url) });
  });

  it("takes credentials include or same-origin, and not omit", () => {
    expectTypeOf(httpUpload).toBeCallableWith({ credentials: "include", url });
    // @ts-expect-error -- an XMLHttpRequest cannot leave cookies out of a same-origin request, so sendwich offers no omit.
    expectTypeOf(httpUpload).toBeCallableWith({ credentials: "omit", url });
  });

  it("rejects field and fields on a raw body", () => {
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

  it("seeds an uploader with an array of saved files only", () => {
    expectTypeOf<
      NonNullable<
        Exclude<
          NonNullable<Parameters<(typeof photos)["uploader"]>[0]>,
          () => void
        >["files"]
      >
    >().toEqualTypeOf<readonly SavedFile<Photo, Caption>[]>();
  });
});
