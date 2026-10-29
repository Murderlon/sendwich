import * as Result from "effect/Result";
import { describe, expect, it } from "vitest";

import type { DecodeError } from "#protocol";
import {
  authorizeRequest,
  authorizeResponse,
  completedResponse,
  decodeJson,
  refPayload,
  routeConfigJson,
  tokenPayload,
  wireError,
} from "#protocol";

import fixtures from "./fixtures/envelopes.json" with { type: "json" };

const envelope = (name: keyof typeof fixtures): string =>
  JSON.stringify(fixtures[name]);

const decoders = {
  authorizeRequest: decodeJson(authorizeRequest),
  authorizeResponse: decodeJson(authorizeResponse),
  completedResponse: decodeJson(completedResponse),
  refPayload: decodeJson(refPayload),
  routeConfigJson: decodeJson(routeConfigJson),
  tokenPayload: decodeJson(tokenPayload),
  wireError: decodeJson(wireError),
};

const failure = (result: Result.Result<object, DecodeError>) =>
  result.pipe(Result.mapError(({ field, message }) => ({ field, message })));

const tokenTypes =
  '"image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/avif" | "video/mp4" | "audio/wav" | "audio/mpeg" | "application/pdf" | "image/svg+xml" | "text/plain"';

describe("wire envelopes", () => {
  it("decodes every envelope in the hand-written fixture", () => {
    expect([
      decoders.authorizeRequest(envelope("authorizeRequest")),
      decoders.authorizeResponse(envelope("authorizeResponse")),
      decoders.completedResponse(envelope("completedResponse")),
      decoders.routeConfigJson(envelope("routeConfigJson")),
      decoders.wireError(envelope("wireError")),
      decoders.tokenPayload(envelope("tokenPayload")),
      decoders.refPayload(envelope("refPayload")),
    ]).toEqual([
      Result.succeed({
        files: [
          {
            meta: { caption: "March" },
            name: "invoice.pdf",
            relativePath: null,
            size: 48_213,
            type: "application/pdf",
          },
          {
            meta: null,
            name: "scan.png",
            relativePath: "scans/scan.png",
            size: 1024,
            type: "image/png",
          },
        ],
        input: { ticketId: "t_42" },
      }),
      Result.succeed({
        files: [
          {
            id: "up_1",
            target: {
              kind: "handler",
              method: "PUT",
              url: "/api/upload?route=attachments",
            },
            token: "tok.sig",
          },
          {
            id: "up_2",
            target: {
              headers: {
                "content-type": "image/png",
                "if-none-match": "*",
                "x-amz-meta-puppy-upload-id": "up_2",
              },
              kind: "direct",
              method: "PUT",
              url: "https://bucket.example/attachments/up_2.png?X-Amz-Signature=abc",
            },
            token: "tok2.sig",
          },
        ],
      }),
      Result.succeed({
        id: "up_1",
        key: "attachments/up_1.pdf",
        ref: "ref.sig",
        result: { attachmentId: 7 },
        url: null,
      }),
      Result.succeed({
        attachments: {
          accept: [
            { maxSize: 8_000_000, pattern: "image/*" },
            { maxSize: 32_000_000, pattern: "application/pdf" },
          ],
          inputRequired: true,
          maxFiles: 10,
        },
      }),
      Result.succeed({
        code: "forbidden",
        data: { field: null, message: "Sign in to change your avatar" },
        message: "Sign in to change your avatar",
        retryable: false,
      }),
      Result.succeed({
        claims: { userId: "u1" },
        expiresAt: 1_767_226_200_000,
        file: {
          ext: ".png",
          meta: {},
          name: "me.png",
          relativePath: null,
          size: 1024,
          type: "image/png",
        },
        id: "up_1",
        issuedAt: 1_767_225_600_000,
        key: "avatars/u1/up_1.png",
        purpose: "upload",
        route: "avatar",
        storageId: "fs",
        target: "handler",
        version: 1,
      }),
      Result.succeed({
        claims: { userId: "u1" },
        expiresAt: 1_767_229_200_000,
        id: "up_1",
        key: "avatars/u1/up_1.png",
        purpose: "ref",
        route: "avatar",
        storageId: "fs",
        version: 1,
      }),
    ]);
  });

  it("drops unknown fields and keeps an absent input absent", () => {
    const decoded = Result.getOrThrow(
      decoders.authorizeRequest(
        '{"files":[{"name":"a.png","size":1,"type":"image/png","relativePath":null,"meta":null,"extra":1}],"debug":true}'
      )
    );

    expect([decoded, Object.hasOwn(decoded, "input")]).toEqual([
      {
        files: [
          {
            meta: null,
            name: "a.png",
            relativePath: null,
            size: 1,
            type: "image/png",
          },
        ],
      },
      false,
    ]);
  });

  it.each([
    [
      '{"code":"too_large","message":"Too big","retryable":false,"hint":"PLATFORM_LIMIT"}',
      {
        code: "too_large",
        hint: "PLATFORM_LIMIT",
        message: "Too big",
        retryable: false,
      },
    ],
    [
      '{"code":"invalid_type","message":"Not a PNG","retryable":false}',
      { code: "invalid_type", message: "Not a PNG", retryable: false },
    ],
    [
      '{"code":"server","message":"Try again","retryable":true,"data":{"ignored":true}}',
      { code: "server", message: "Try again", retryable: true },
    ],
  ])(
    "decodes the error %s with only the fields its code carries",
    (body, value) => {
      expect(decoders.wireError(body)).toEqual(Result.succeed(value));
    }
  );

  const file =
    '{"name":"a.png","size":1,"type":"image/png","relativePath":null,"meta":null}';

  it.each<[string, keyof typeof decoders, string, string | null, string]>([
    [
      "a size sent as a string",
      "authorizeRequest",
      '{"files":[{"name":"a.png","size":"12","type":"image/png","relativePath":null,"meta":null}]}',
      "files[0].size",
      "Expected number",
    ],
    [
      "a negative size",
      "authorizeRequest",
      '{"files":[{"name":"a.png","size":-1,"type":"image/png","relativePath":null,"meta":null}]}',
      "files[0].size",
      "Expected a value greater than or equal to 0",
    ],
    [
      "a missing name",
      "authorizeRequest",
      `{"files":[${file},{"size":1,"type":"image/png","relativePath":null,"meta":null}]}`,
      "files[1].name",
      "Missing key",
    ],
    [
      "a missing meta",
      "authorizeRequest",
      '{"files":[{"name":"a.png","size":1,"type":"image/png","relativePath":null}]}',
      "files[0].meta",
      "Missing key",
    ],
    [
      "no files",
      "authorizeRequest",
      '{"files":[]}',
      "files",
      "Expected a value with a length of at least 1",
    ],
    [
      "an unknown target kind",
      "authorizeResponse",
      '{"files":[{"id":"a","token":"t","target":{"kind":"multipart","url":"https://bucket","method":"PUT"}}]}',
      "files[0].target",
      'Expected an upload target of kind "handler" or "direct"',
    ],
    [
      "a direct target without headers",
      "authorizeResponse",
      '{"files":[{"id":"a","token":"t","target":{"kind":"direct","url":"https://bucket","method":"PUT"}}]}',
      "files[0].target.headers",
      "Missing key",
    ],
    [
      "a POST target",
      "authorizeResponse",
      '{"files":[{"id":"a","token":"t","target":{"kind":"handler","url":"/u","method":"POST"}}]}',
      "files[0].target",
      'Expected an upload target of kind "handler" or "direct"',
    ],
    [
      "a missing ref",
      "completedResponse",
      '{"id":"a","key":"k","url":null,"result":null}',
      "ref",
      "Missing key",
    ],
    [
      "a negative maxSize",
      "routeConfigJson",
      '{"avatar":{"accept":[{"pattern":"image/*","maxSize":-1}],"maxFiles":1,"inputRequired":false}}',
      "avatar.accept[0].maxSize",
      "Expected a value greater than or equal to 0",
    ],
    [
      "zero maxFiles",
      "routeConfigJson",
      '{"avatar":{"accept":[{"pattern":"image/*","maxSize":1}],"maxFiles":0,"inputRequired":false}}',
      "avatar.maxFiles",
      "Expected a value greater than or equal to 1",
    ],
    [
      "a client-only code",
      "wireError",
      '{"code":"network","message":"x","retryable":true}',
      null,
      "Expected an error with a puppy error code",
    ],
    [
      "an unknown code",
      "wireError",
      '{"code":"teapot","message":"x","retryable":false}',
      null,
      "Expected an error with a puppy error code",
    ],
    [
      "an unknown hint",
      "wireError",
      '{"code":"too_large","message":"x","retryable":false,"hint":"OTHER"}',
      "hint",
      'Expected "BODY_SIZE_LIMIT" | "PLATFORM_LIMIT"',
    ],
    [
      "forbidden without data",
      "wireError",
      '{"code":"forbidden","message":"x","retryable":false}',
      "data",
      "Missing key",
    ],
    [
      "a ref presented as a token",
      "tokenPayload",
      envelope("refPayload"),
      "file",
      "Missing key",
    ],
    [
      "a future token version",
      "tokenPayload",
      envelope("tokenPayload").replace('"version":1', '"version":2'),
      "version",
      "Expected 1",
    ],
    [
      "a token without the file extension",
      "tokenPayload",
      envelope("tokenPayload").replace(',"ext":".png"', ""),
      "file.ext",
      "Missing key",
    ],
    [
      "a token whose type is not a normalized registry type",
      "tokenPayload",
      envelope("tokenPayload").replace(
        '"type":"image/png"',
        '"type":"Image/PNG"'
      ),
      "file.type",
      `Expected ${tokenTypes}`,
    ],
    [
      "a token signed for an unknown transport",
      "tokenPayload",
      envelope("tokenPayload").replace(
        '"target":"handler"',
        '"target":"multipart"'
      ),
      "target",
      'Expected "handler" | "direct"',
    ],
    [
      "a token presented as a ref",
      "refPayload",
      envelope("tokenPayload"),
      "purpose",
      'Expected "ref"',
    ],
    [
      "a body that is not JSON",
      "completedResponse",
      "<html>502</html>",
      null,
      "Expected a valid JSON string",
    ],
    ["an array body", "completedResponse", "[]", null, "Expected object"],
  ])("fails on %s, naming the field", (_, decoder, body, field, message) => {
    const decoded: Result.Result<object, DecodeError> = decoders[decoder](body);

    expect(failure(decoded)).toEqual(
      Result.fail({
        field,
        message: field === null ? message : `${field}: ${message}`,
      })
    );
  });
});
