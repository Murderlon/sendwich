import * as Schema from "effect/Schema";
import { s3Upload } from "puppy/client";
import type {
  S3EndpointObject,
  S3EndpointOptions,
  S3Object,
  S3Request,
  S3SignOptions,
  S3UploadContext,
  S3SignedRequest,
  UploadHandle,
} from "puppy/client";
import { s3Handler } from "puppy/server";
import { describe, expectTypeOf, it } from "vitest";

import type { NoMeta } from "../../src/client/types.js";

interface Caption {
  readonly caption: string;
}

interface Album {
  readonly albumId: string;
}

const url = "https://photos.s3.us-east-1.amazonaws.com/a.png?X-Amz-Signature=s";

const routeOptions = {
  authorize: () => ({ key: () => "a", owner: "user-1" }),
  bucket: {
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
    endpoint: "https://photos.s3.us-east-1.amazonaws.com",
    region: "us-east-1",
  },
  name: "albums",
  secret: "a test secret that is at least 32 bytes long",
};

const albums = s3Handler({
  ...routeOptions,
  input: Schema.toStandardSchemaV1(Schema.Struct({ albumId: Schema.String })),
  onUploaded: ({ object, url: readUrl }) =>
    readUrl(object.key).then((signed) => ({ url: signed })),
});

const unconfirmed = s3Handler(routeOptions);

const numbered = s3Handler({
  ...routeOptions,
  authorize: ({ input }) => {
    expectTypeOf(input).toEqualTypeOf<{ readonly albumId: number }>();

    return { key: () => `albums/${input.albumId}`, owner: "user-1" };
  },
  input: Schema.toStandardSchemaV1(
    Schema.Struct({ albumId: Schema.FiniteFromString })
  ),
});

const silent = s3Handler({
  ...routeOptions,
  onUploaded: (): Promise<void> => Promise.resolve(),
});

const rated = s3Handler({
  ...routeOptions,
  meta: Schema.toStandardSchemaV1(
    Schema.Struct({ rating: Schema.FiniteFromString })
  ),
});

const anyMeta = s3Handler({
  ...routeOptions,
  meta: Schema.toStandardSchemaV1(Schema.Unknown),
});

const untypedMeta = s3Handler({
  ...routeOptions,
  meta: Schema.toStandardSchemaV1(Schema.Any),
});

declare const photo: File;

declare const midnight: Date;

const dated = s3Handler({
  ...routeOptions,
  onUploaded: ({ object }) => ({
    at: midnight,
    key: object.key,
    log: () => object.key,
    note: undefined,
    times: [midnight, undefined],
  }),
});

describe("s3Upload", () => {
  it("resolves each file signed with sign to its key alone, with no meta and no input unless declared", () => {
    expectTypeOf(s3Upload({ sign: () => ({ url }) })).toEqualTypeOf<
      UploadHandle<S3Object, NoMeta, undefined>
    >();
    expectTypeOf<S3Object>().toEqualTypeOf<{ readonly key: string }>();
  });

  it("types a file uploaded through an endpoint with no route type as unknown, because the route may have a hook", () => {
    expectTypeOf(s3Upload({ endpoint: "/api/uploads/avatar" })).toEqualTypeOf<
      UploadHandle<unknown, NoMeta, undefined>
    >();
  });

  it("resolves each file uploaded through a route with onUploaded to what the hook returned, and takes the route's input", () => {
    expectTypeOf(
      s3Upload<typeof albums>({ endpoint: "/api/uploads/album" })
    ).toEqualTypeOf<
      UploadHandle<{ url: string }, NoMeta, { readonly albumId: string }>
    >();
  });

  it("resolves each file uploaded through a route whose hook returns nothing to nothing", () => {
    expectTypeOf(
      s3Upload<typeof silent>({ endpoint: "/api/uploads/album" })
    ).toEqualTypeOf<UploadHandle<void, NoMeta, undefined>>();
  });

  it("takes the input the route's schema accepts, not what it parses to", () => {
    expectTypeOf(
      s3Upload<typeof numbered>({ endpoint: "/api/uploads/album" })
    ).toEqualTypeOf<
      UploadHandle<S3EndpointObject, NoMeta, { readonly albumId: string }>
    >();
  });

  it("types what the hook returned as the JSON the route answers", () => {
    expectTypeOf(
      s3Upload<typeof dated>({ endpoint: "/api/uploads/album" })
    ).toEqualTypeOf<
      UploadHandle<
        {
          at: string;
          key: string;
          times: (string | null)[];
        },
        NoMeta,
        undefined
      >
    >();
  });

  it("refuses a meta type in the route slot at the call", () => {
    expectTypeOf(
      // @ts-expect-error -- the one type argument of an endpoint is its route, which sets the meta type.
      () => s3Upload<Caption>({ endpoint: "/api" })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- an index signature does not make a meta type a route.
      () => s3Upload<Readonly<Record<string, string>>>({ endpoint: "/api" })
    ).toBeFunction();
  });

  it("refuses a meta type after the route, because the route sets meta", () => {
    expectTypeOf(
      // @ts-expect-error -- the route's meta schema alone sets the meta type, so an endpoint takes no meta type argument.
      () => s3Upload<typeof albums, Caption>({ endpoint: "/api/uploads/album" })
    ).toBeFunction();
  });

  it("takes the meta the route's meta schema accepts, not what it parses to", () => {
    expectTypeOf(
      s3Upload<typeof rated>({ endpoint: "/api/uploads/rated" })
    ).toEqualTypeOf<
      UploadHandle<S3EndpointObject, { readonly rating: string }, undefined>
    >();
  });

  it("takes any meta through a route whose meta schema accepts unknown or any", () => {
    expectTypeOf(
      s3Upload<typeof anyMeta>({ endpoint: "/api/uploads/any" })
    ).toEqualTypeOf<UploadHandle<S3EndpointObject, unknown, undefined>>();
    expectTypeOf(() =>
      s3Upload<typeof anyMeta>({ endpoint: "/api/uploads/any" }).upload(
        [photo],
        { meta: () => ({ caption: "hi" }) }
      )
    ).toBeFunction();
    expectTypeOf(() =>
      s3Upload<typeof untypedMeta>({ endpoint: "/api/uploads/any" }).upload(
        [photo],
        { meta: () => ({ caption: "hi" }) }
      )
    ).toBeFunction();
  });

  it("takes headers as a record or a function of the signal, and credentials, with endpoint only", () => {
    type Headers = Readonly<Record<string, string>>;

    expectTypeOf<S3EndpointOptions["headers"]>().toEqualTypeOf<
      | Headers
      | ((context: {
          readonly signal: AbortSignal;
        }) => Headers | Promise<Headers>)
      | undefined
    >();
    expectTypeOf<S3EndpointOptions["credentials"]>().toEqualTypeOf<
      "include" | "omit" | "same-origin" | undefined
    >();
    expectTypeOf(() =>
      s3Upload<typeof unconfirmed>({
        credentials: "include",
        endpoint: "/api/uploads/avatar",
        headers: ({ signal }) =>
          Promise.resolve({ "x-aborted": String(signal.aborted) }),
      })
    ).returns.toEqualTypeOf<
      UploadHandle<S3EndpointObject, NoMeta, undefined>
    >();
    expectTypeOf(
      // @ts-expect-error -- headers go only to an s3Handler route, and sign returns the headers of each S3 request.
      () => s3Upload({ headers: { authorization: "a" }, sign: () => ({ url }) })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- credentials go only to an s3Handler route.
      () => s3Upload({ credentials: "include", sign: () => ({ url }) })
    ).toBeFunction();
  });

  it("resolves each file uploaded through a route without onUploaded to its key and token", () => {
    expectTypeOf(
      s3Upload<typeof unconfirmed>({ endpoint: "/api/uploads/avatar" })
    ).toEqualTypeOf<UploadHandle<S3EndpointObject, NoMeta, undefined>>();
    expectTypeOf<S3EndpointObject>().toEqualTypeOf<{
      readonly key: string;
      readonly token: string;
    }>();
  });

  it("takes meta and input as the type arguments of sign", () => {
    expectTypeOf(
      s3Upload<Caption, Album>({ sign: () => ({ url }) })
    ).toEqualTypeOf<UploadHandle<S3Object, Caption, Album>>();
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
    expectTypeOf(() =>
      s3Upload({
        accept: ["image/*"],
        maxFiles: 10,
        maxSize: "10MB",
        messages: { size: () => "too big" },
        multipart: (file: File) => file.size > 1_000_000,
        sign: () => ({ url }),
        timeout: 30_000,
      })
    ).returns.toEqualTypeOf<UploadHandle<S3Object, NoMeta, undefined>>();
    expectTypeOf(() =>
      s3Upload({
        accept: ["image/*"],
        endpoint: "/api/uploads/avatar",
        maxSize: "4MB",
        multipart: true,
      })
    ).returns.toEqualTypeOf<UploadHandle<unknown, NoMeta, undefined>>();
    expectTypeOf(
      // @ts-expect-error -- every upload needs a signed URL.
      () => s3Upload({ maxFiles: 1 })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- the s3Handler route signs, so sign does not go with endpoint.
      () => s3Upload({ endpoint: "/api", sign: () => ({ url }) })
    ).toBeFunction();
    expectTypeOf(
      // @ts-expect-error -- the s3Handler route names the key, so key does not go with endpoint.
      () => s3Upload({ endpoint: "/api", key: () => "a" })
    ).toBeFunction();
  });
});
