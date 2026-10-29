import { httpUpload } from "puppy/client";
import type {
  BoundUploader,
  CompletedFile,
  FailedFile,
  RouteClient,
  UploadError,
  UploadFile,
  UploadHandle,
  UploadResult,
  Uploader,
  UploaderSnapshot,
} from "puppy/client";
import type { ErrorData, RouteContract } from "puppy/server";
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

declare const verified: UploadHandle<Photo, Caption, undefined, "verified">;

declare const unverified: UploadHandle<Photo, Caption, undefined, "unverified">;

declare const albums: UploadHandle<Photo, Caption, Album, "unverified">;

describe("two-argument spellings", () => {
  it("keep a string key and ref and the app's ErrorData", () => {
    expectTypeOf<
      CompletedFile<Photo, Caption>["key"]
    >().toEqualTypeOf<string>();
    expectTypeOf<
      CompletedFile<Photo, Caption>["ref"]
    >().toEqualTypeOf<string>();
    expectTypeOf<CompletedFile<Photo, Caption>["url"]>().toEqualTypeOf<
      string | null
    >();
    expectTypeOf<DataOf<UploadError>>().toEqualTypeOf<ErrorData>();
    expectTypeOf<
      DataOf<FailedFile<Caption>["error"]>
    >().toEqualTypeOf<ErrorData>();
    expectTypeOf<
      Extract<UploadFile<Photo, Caption>, { readonly key: unknown }>["key"]
    >().toEqualTypeOf<string>();
    expectTypeOf<
      UploadResult<Photo, Caption>["completed"][number]["ref"]
    >().toEqualTypeOf<string>();
    expectTypeOf<
      DataOf<UploadResult<Photo, Caption>["error"]>
    >().toEqualTypeOf<ErrorData>();
    expectTypeOf<
      UploaderSnapshot<Photo, Caption>["files"][number]
    >().toEqualTypeOf<UploadFile<Photo, Caption>>();
    expectTypeOf<
      ReturnType<Uploader<Photo, Caption>["getSnapshot"]>
    >().toEqualTypeOf<UploaderSnapshot<Photo, Caption>>();
    expectTypeOf<
      DataOf<BoundUploader<Photo, Caption>["error"]>
    >().toEqualTypeOf<ErrorData>();
  });
});

describe("unverified files", () => {
  it("have null identity and unknown error data", () => {
    type Done = CompletedFile<Photo, Caption, "unverified">;

    expectTypeOf<Done["key"]>().toEqualTypeOf<null>();
    expectTypeOf<Done["ref"]>().toEqualTypeOf<null>();
    expectTypeOf<Done["url"]>().toEqualTypeOf<null>();
    expectTypeOf<Done["result"]>().toEqualTypeOf<Photo>();
    expectTypeOf<DataOf<UploadError<"unverified">>>().toBeUnknown();
    expectTypeOf<
      DataOf<FailedFile<Caption, "unverified">["error"]>
    >().toBeUnknown();
  });

  it("reach the uploader's snapshot, its one-shot result and its callbacks", () => {
    type Options = NonNullable<Parameters<typeof unverified.uploader>[0]>;

    type Completed = Parameters<NonNullable<Options["onFileComplete"]>>[0];

    expectTypeOf<Completed["key"]>().toEqualTypeOf<null>();
    expectTypeOf<Completed["result"]>().toEqualTypeOf<Photo>();
    expectTypeOf<ReturnType<typeof unverified.uploader>>().toEqualTypeOf<
      Uploader<Photo, Caption, "unverified">
    >();
    expectTypeOf<ReturnType<typeof unverified.upload>>().toEqualTypeOf<
      Promise<UploadResult<Photo, Caption, "unverified">>
    >();
    expectTypeOf<
      UploaderSnapshot<Photo, Caption, "unverified">["files"][number]
    >().toEqualTypeOf<UploadFile<Photo, Caption, "unverified">>();
    expectTypeOf<ReturnType<typeof verified.uploader>>().toEqualTypeOf<
      Uploader<Photo, Caption>
    >();
  });

  it("take no config option", () => {
    const config = { accept: [], inputRequired: false, maxFiles: 1 };

    expectTypeOf<typeof verified.uploader>().toBeCallableWith({ config });
    // @ts-expect-error -- a standalone handle declares its restrictions itself, so its uploader takes no config.
    expectTypeOf<typeof unverified.uploader>().toBeCallableWith({ config });
  });
});

describe("required input", () => {
  it("keeps the options argument and its input property required", () => {
    type Albums = typeof albums;

    expectTypeOf<Albums["uploader"]>().toBeCallableWith({
      input: { albumId: "a1" },
    });
    expectTypeOf<Albums["uploader"]>().toBeCallableWith({
      input: () => ({ albumId: "a1" }),
    });
    expectTypeOf<Albums["upload"]>().toBeCallableWith([], {
      input: { albumId: "a1" },
    });
    // @ts-expect-error -- the handle's input is required, so the options argument is too.
    expectTypeOf<Albums["uploader"]>().toBeCallableWith();
    // @ts-expect-error -- the handle's input is required, so options must carry it.
    expectTypeOf<Albums["uploader"]>().toBeCallableWith({ autoUpload: true });
    // @ts-expect-error -- the handle's input is required on one-shot uploads too.
    expectTypeOf<Albums["upload"]>().toBeCallableWith([]);
    expectTypeOf<(typeof unverified)["uploader"]>().toBeCallableWith();
    expectTypeOf<(typeof unverified)["upload"]>().toBeCallableWith([]);
  });
});

describe("RouteClient", () => {
  it("is the verified specialization of UploadHandle", () => {
    interface Contract extends RouteContract {
      readonly result: Photo;
      readonly metaIn: Caption;
      readonly inputIn: Album;
    }

    expectTypeOf<RouteClient<Contract>>().toEqualTypeOf<
      UploadHandle<Photo, Caption, Album, "verified">
    >();
  });
});

describe("httpUpload", () => {
  type NoMeta = Readonly<Record<string, never>>;

  it("infers the result from result, and is unknown without it", () => {
    const photos = httpUpload({
      result: (response: Response) => response.headers.get("location"),
      url: "https://api.example.com/photos",
    });

    const untyped = httpUpload({ url: "https://api.example.com/photos" });

    expectTypeOf(photos).toEqualTypeOf<
      UploadHandle<string | null, NoMeta, undefined, "unverified">
    >();
    expectTypeOf(untyped).toEqualTypeOf<
      UploadHandle<unknown, NoMeta, undefined, "unverified">
    >();
  });

  it("types fields and headers with the declared meta and input", () => {
    expectTypeOf(httpUpload<Photo, Caption, Album>).toBeCallableWith({
      fields: ({ input, meta }) => ({
        albumId: input.albumId,
        caption: meta.caption ?? "",
      }),
      headers: ({ file }) => ({ "x-name": file.name }),
      result: () => ({ id: "p1" }),
      url: "https://api.example.com/photos",
    });
  });

  it("requires result for a declared result, and rejects field and fields on a raw body", () => {
    const url = "https://api.example.com/photos";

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
    expectTypeOf(httpUpload).toBeCallableWith({ body: "raw", url });
  });
});
