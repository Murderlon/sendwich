import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { s3Handler } from "puppy/server";

import type {
  EndpointRequest,
  SignRequest,
  StartRequest,
} from "../../src/protocol/endpoint.js";
import { openResponse } from "../../src/protocol/endpoint.js";
import { sign } from "./backend.js";

const minio = "http://localhost:9002/puppy";

const handler = s3Handler({
  authorize: () => ({ key: (file) => `server/${file.name}`, owner: "user-1" }),
  bucket: {
    credentials: {
      accessKeyId: "puppyminio",
      secretAccessKey: "puppyminiosecret",
    },
    endpoint: minio,
    region: "us-east-1",
  },
  name: "server",
  secret: "a test secret that is at least 32 bytes long",
});

const signed = Schema.decodeUnknownEffect(
  Schema.Struct({
    headers: Schema.Record(Schema.String, Schema.String),
    url: Schema.String,
  })
);

const started = Schema.decodeUnknownEffect(
  Schema.Struct({
    files: Schema.Tuple([Schema.Struct({ grant: Schema.String })]),
  })
);

const post = (body: EndpointRequest) =>
  Effect.promise(() =>
    handler(
      new Request("https://app.example.com/api/uploads", {
        body: JSON.stringify(body),
        method: "POST",
      })
    )
      .then((response) => response.json())
      .then(Schema.decodeUnknownPromise(Schema.Json))
  );

const grantFor = (file: StartRequest["files"][number]) =>
  post({ files: [file], type: "start" }).pipe(
    Effect.flatMap(started),
    Effect.map(({ files }) => files[0].grant),
    Effect.orDie
  );

const openFor = (grant: string) =>
  post({ grant, type: "open" }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(openResponse)),
    Effect.orDie
  );

const signFor = (message: SignRequest) =>
  post(message).pipe(Effect.flatMap(signed), Effect.orDie);

const send = (
  {
    headers,
    url,
  }: { readonly headers: Record<string, string>; readonly url: string },
  method: string,
  body: string | Uint8Array
) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test sends the presigned request to MinIO through the platform fetch
    fetch(url, { body, headers, method }).then((response) =>
      response.text().then((text) => ({
        code: /<Code>(?<code>[^<]+)<\/Code>/u.exec(text)?.groups?.code ?? null,
        etag: response.headers.get("etag"),
        status: response.status,
        text,
      }))
    )
  );

const stored = (key: string) =>
  Effect.gen(function* readBack() {
    const url = yield* sign("GET", key);

    return yield* Effect.promise(() =>
      // @effect-diagnostics-next-line globalFetchInEffect:off -- this integration test reads the object back through the platform fetch
      fetch(url).then((response) =>
        response.text().then((body) => ({
          body,
          status: response.status,
          type: response.headers.get("content-type"),
        }))
      )
    );
  });

describe.skipIf(process.env.PUPPY_MINIO !== "1")("s3Handler on MinIO", () => {
  it.live(
    "MinIO refuses a PUT whose length or type differs from the grant, and stores the exact one",
    () =>
      Effect.gen(function* putWithinGrant() {
        const grant = yield* grantFor({
          name: "exact.txt",
          relativePath: null,
          size: 10,
          type: "text/plain",
        });

        const put = yield* signFor({
          grant,
          operation: "putObject",
          type: "sign",
        });

        expect(put.headers).toStrictEqual({ "content-type": "text/plain" });

        const outcomes = [
          yield* send(put, "PUT", "x".repeat(11)),
          yield* send(put, "PUT", "x".repeat(9)),
          yield* send(
            { ...put, headers: { "content-type": "text/html" } },
            "PUT",
            "x".repeat(10)
          ),
          yield* send(put, "PUT", "x".repeat(10)),
        ];

        expect(
          outcomes.map(({ code, status }) => [status, code])
        ).toStrictEqual([
          [403, "SignatureDoesNotMatch"],
          [403, "SignatureDoesNotMatch"],
          [403, "SignatureDoesNotMatch"],
          [200, null],
        ]);
        expect(yield* stored("server/exact.txt")).toStrictEqual({
          body: "x".repeat(10),
          status: 200,
          type: "text/plain",
        });
      })
  );

  it.live(
    "MinIO takes each part only at its granted length, and the handler signs no part past the last",
    () =>
      Effect.gen(function* partsWithinGrant() {
        const size = 5 * 1024 * 1024 + 3;

        const bytes = Uint8Array.from(
          { length: size },
          (_, index) => 97 + (index % 26)
        );

        const { grant, uploadId } = yield* openFor(
          yield* grantFor({
            name: "parts.bin",
            relativePath: null,
            size,
            type: "application/octet-stream",
          })
        );

        const part = (partNumber: number) =>
          signFor({
            grant,
            operation: "uploadPart",
            partNumber,
            type: "sign",
            uploadId,
          });

        const first = yield* send(
          yield* part(1),
          "PUT",
          bytes.slice(0, 5 * 1024 * 1024)
        );

        const second = yield* part(2);

        const long = yield* send(
          second,
          "PUT",
          bytes.slice(5 * 1024 * 1024 - 1)
        );

        const exact = yield* send(second, "PUT", bytes.slice(5 * 1024 * 1024));

        expect([
          first.status,
          long.status,
          long.code,
          exact.status,
        ]).toStrictEqual([200, 403, "SignatureDoesNotMatch", 200]);
        expect(
          yield* post({
            grant,
            operation: "uploadPart",
            partNumber: 3,
            type: "sign",
            uploadId,
          })
        ).toStrictEqual({
          code: "forbidden",
          detail:
            "Part 3 is past the 2 parts the upload grant covers. Upload the file in parts of 5242880 bytes.",
          message: "The upload was not allowed. Try again.",
        });

        const complete = yield* signFor({
          grant,
          operation: "completeMultipartUpload",
          type: "sign",
          uploadId,
        });

        const completed = yield* send(
          { ...complete, headers: { "content-type": "application/xml" } },
          "POST",
          `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>${first.etag}</ETag></Part><Part><PartNumber>2</PartNumber><ETag>${exact.etag}</ETag></Part></CompleteMultipartUpload>`
        );

        expect(completed.status).toBe(200);
        expect((yield* stored("server/parts.bin")).body.length).toBe(size);
      })
  );

  it.live(
    "refuses to complete an earlier upload under a later, smaller grant for the same key",
    () =>
      Effect.gen(function* earlierUpload() {
        const html = "<script>alert(1)</script>";

        const earlier = yield* openFor(
          yield* grantFor({
            name: "reused.png",
            relativePath: null,
            size: html.length,
            type: "text/html",
          })
        );

        const part = yield* signFor({
          grant: earlier.grant,
          operation: "uploadPart",
          partNumber: 1,
          type: "sign",
          uploadId: earlier.uploadId,
        });

        const sent = yield* send(part, "PUT", html);

        const later = yield* grantFor({
          name: "reused.png",
          relativePath: null,
          size: 1,
          type: "image/png",
        });

        expect(sent.status).toBe(200);
        expect(
          yield* post({
            grant: later,
            operation: "completeMultipartUpload",
            type: "sign",
            uploadId: earlier.uploadId,
          })
        ).toStrictEqual({
          code: "forbidden",
          detail:
            "The upload grant does not cover this multipart upload. Retry the file to start the upload again.",
          message: "The upload was not allowed. Try again.",
        });
      })
  );
});
