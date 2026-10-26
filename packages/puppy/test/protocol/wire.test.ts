import { describe, expect, it } from "vitest";

import type { Decoder } from "#protocol";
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

describe("wire envelopes", () => {
  it("decodes every envelope in the hand-written fixture", () => {
    expect([
      decodeJson(authorizeRequest, envelope("authorizeRequest")),
      decodeJson(authorizeResponse, envelope("authorizeResponse")),
      decodeJson(completedResponse, envelope("completedResponse")),
      decodeJson(routeConfigJson, envelope("routeConfigJson")),
      decodeJson(wireError, envelope("wireError")),
      decodeJson(tokenPayload, envelope("tokenPayload")),
      decodeJson(refPayload, envelope("refPayload")),
    ]).toEqual([
      {
        ok: true,
        value: {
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
        },
      },
      {
        ok: true,
        value: {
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
          ],
        },
      },
      {
        ok: true,
        value: {
          id: "up_1",
          key: "attachments/up_1.pdf",
          ref: "ref.sig",
          result: { attachmentId: 7 },
          url: null,
        },
      },
      {
        ok: true,
        value: {
          attachments: {
            accept: [
              { maxSize: 8_000_000, pattern: "image/*" },
              { maxSize: 32_000_000, pattern: "application/pdf" },
            ],
            inputRequired: true,
            maxFiles: 10,
          },
        },
      },
      {
        ok: true,
        value: {
          code: "forbidden",
          data: { field: null, message: "Sign in to change your avatar" },
          message: "Sign in to change your avatar",
          retryable: false,
        },
      },
      {
        ok: true,
        value: {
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
          input: undefined,
          issuedAt: 1_767_225_600_000,
          key: "avatars/u1/up_1.png",
          purpose: "upload",
          route: "avatar",
          storageId: "fs",
          target: "handler",
          version: 1,
        },
      },
      {
        ok: true,
        value: {
          claims: { userId: "u1" },
          expiresAt: 1_767_229_200_000,
          id: "up_1",
          key: "avatars/u1/up_1.png",
          purpose: "ref",
          route: "avatar",
          storageId: "fs",
          version: 1,
        },
      },
    ]);
  });

  it("drops unknown fields and keeps an absent input absent", () => {
    expect(
      decodeJson(
        authorizeRequest,
        '{"files":[{"name":"a.png","size":1,"type":"image/png","relativePath":null,"meta":null,"extra":1}],"debug":true}'
      )
    ).toEqual({
      ok: true,
      value: {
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
    });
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
      {
        code: "invalid_type",
        hint: undefined,
        message: "Not a PNG",
        retryable: false,
      },
    ],
    [
      '{"code":"server","message":"Try again","retryable":true,"data":{"ignored":true}}',
      { code: "server", message: "Try again", retryable: true },
    ],
  ])(
    "decodes the error %s with only the fields its code carries",
    (body, value) => {
      expect(decodeJson(wireError, body)).toEqual({ ok: true, value });
    }
  );

  const file =
    '{"name":"a.png","size":1,"type":"image/png","relativePath":null,"meta":null}';

  it.each<[string, Decoder<unknown>, string, string | null, string]>([
    [
      "a size sent as a string",
      authorizeRequest,
      '{"files":[{"name":"a.png","size":"12","type":"image/png","relativePath":null,"meta":null}]}',
      "files[0].size",
      "files[0].size must be a non-negative whole number",
    ],
    [
      "a negative size",
      authorizeRequest,
      '{"files":[{"name":"a.png","size":-1,"type":"image/png","relativePath":null,"meta":null}]}',
      "files[0].size",
      "files[0].size must be a non-negative whole number",
    ],
    [
      "a missing name",
      authorizeRequest,
      `{"files":[${file},{"size":1,"type":"image/png","relativePath":null,"meta":null}]}`,
      "files[1].name",
      "files[1].name must be a string",
    ],
    [
      "a missing meta",
      authorizeRequest,
      '{"files":[{"name":"a.png","size":1,"type":"image/png","relativePath":null}]}',
      "files[0].meta",
      "files[0].meta must be present",
    ],
    [
      "no files",
      authorizeRequest,
      '{"files":[]}',
      "files",
      "files must be an array of at least 1",
    ],
    [
      "an unknown target kind",
      authorizeResponse,
      '{"files":[{"id":"a","token":"t","target":{"kind":"direct","url":"https://bucket"}}]}',
      "files[0].target.kind",
      "files[0].target.kind must be one of handler",
    ],
    [
      "a POST target",
      authorizeResponse,
      '{"files":[{"id":"a","token":"t","target":{"kind":"handler","url":"/u","method":"POST"}}]}',
      "files[0].target.method",
      'files[0].target.method must be "PUT"',
    ],
    [
      "a missing ref",
      completedResponse,
      '{"id":"a","key":"k","url":null,"result":null}',
      "ref",
      "ref must be a string",
    ],
    [
      "a negative maxSize",
      routeConfigJson,
      '{"avatar":{"accept":[{"pattern":"image/*","maxSize":-1}],"maxFiles":1,"inputRequired":false}}',
      "avatar.accept[0].maxSize",
      "avatar.accept[0].maxSize must be a non-negative whole number",
    ],
    [
      "a client-only code",
      wireError,
      '{"code":"network","message":"x","retryable":true}',
      "code",
      "code must be a puppy error code",
    ],
    [
      "an unknown code",
      wireError,
      '{"code":"teapot","message":"x","retryable":false}',
      "code",
      "code must be a puppy error code",
    ],
    [
      "an unknown hint",
      wireError,
      '{"code":"too_large","message":"x","retryable":false,"hint":"OTHER"}',
      "hint",
      'hint must be "BODY_SIZE_LIMIT" or "PLATFORM_LIMIT"',
    ],
    [
      "forbidden without data",
      wireError,
      '{"code":"forbidden","message":"x","retryable":false}',
      "data",
      "data must be present",
    ],
    [
      "a ref presented as a token",
      tokenPayload,
      envelope("refPayload"),
      "file",
      "file must be an object",
    ],
    [
      "a future token version",
      tokenPayload,
      envelope("tokenPayload").replace('"version":1', '"version":2'),
      "version",
      "version must be 1",
    ],
    [
      "a token without the file extension",
      tokenPayload,
      envelope("tokenPayload").replace(',"ext":".png"', ""),
      "file.ext",
      "file.ext must be a string",
    ],
    [
      "a token signed for another transport",
      tokenPayload,
      envelope("tokenPayload").replace(
        '"target":"handler"',
        '"target":"direct"'
      ),
      "target",
      "target must be one of handler",
    ],
    [
      "a token presented as a ref",
      refPayload,
      envelope("tokenPayload"),
      "purpose",
      'purpose must be "ref"',
    ],
    [
      "a body that is not JSON",
      completedResponse,
      "<html>502</html>",
      null,
      "The body is not valid JSON",
    ],
    ["an array body", completedResponse, "[]", null, "Expected an object"],
    [
      "a __proto__ key",
      authorizeRequest,
      `{"files":[${file}],"input":{"__proto__":{"admin":true}}}`,
      null,
      'The body nests deeper than 64 levels or uses the reserved key "__proto__"',
    ],
    [
      "nesting past 64 levels",
      authorizeRequest,
      `{"files":[${file}],"input":${"[".repeat(64)}${"]".repeat(64)}}`,
      null,
      'The body nests deeper than 64 levels or uses the reserved key "__proto__"',
    ],
  ])("fails on %s, naming the field", (_, decoder, body, field, message) => {
    expect(decodeJson(decoder, body)).toEqual({ field, message, ok: false });
  });
});
