import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import {
  contentTypeOf,
  keyClash,
  objectKey,
  partSizeOf,
  tagOf,
} from "#protocol";
import type { S3Request } from "#protocol/types";

import { failure, serverFailure, userMessages } from "./failure.js";
import type {
  Authority,
  S3Context,
  SignedRequest,
  Target,
} from "./s3-authority.js";
import { phraseOf, signsWith } from "./s3-authority.js";
import { signedRequestOf } from "./s3-replies.js";
import { called, randomKey } from "./shared.js";
import type { PreparedFile } from "./strategy.js";
import { placeOf } from "./transport.js";
import type { S3SignedRequest, S3SignOptions } from "./types.js";

const signAnswer = (
  answer: S3SignedRequest | { readonly deny: string }
): Option.Option<{ readonly deny: string } | SignedRequest> =>
  Predicate.hasProperty(answer, "deny") && Predicate.isString(answer.deny)
    ? Option.some({ deny: answer.deny })
    : signedRequestOf(answer);

const keyOf = (key: string) =>
  Predicate.isString(key) ? Result.getSuccess(objectKey(key)) : Option.none();

const signer = "the sign option";

const signs = signsWith(signer);

const signProblem = (request: S3Request) => (detail: string) =>
  serverFailure(
    `sendwich/client could not sign ${request.operation} of "${request.key}" with the sign option of s3Upload: ${detail}. Return { url, headers } with the URL presigned for ${phraseOf(request)}, and the headers it was signed with.`
  );

export const signAuthority = <Meta, Input>({
  key,
  sign,
}: Pick<S3SignOptions<Meta, Input>, "key" | "sign">): Authority<
  Meta,
  Input,
  undefined
> => {
  const signed = (request: S3Request, context: S3Context<Meta, Input>) =>
    called(
      (signal) => sign(request, { ...context, signal }),
      signProblem(request),
      [
        signAnswer,
        "it did not return an object with an absolute url and string header values, or { deny } with the message to show",
      ]
    ).pipe(
      Effect.flatMap((answer) =>
        "deny" in answer
          ? Effect.fail(
              failure(
                {
                  code: "forbidden",
                  data: answer,
                  detail: `The sign option of s3Upload denied ${request.operation} of "${request.key}": it returned { deny }, so sendwich/client showed its text. Return { url, headers } to let the file upload.`,
                  retryable: false,
                },
                answer.deny
              )
            )
          : Effect.succeed(answer)
      )
    );

  const target = (input: Input, prepared: PreparedFile<Meta>) => {
    const { file, meta, relativePath } = prepared;
    const context: S3Context<Meta, Input> = { file, input, meta, relativePath };

    const naming =
      key === undefined
        ? randomKey.pipe(Effect.map((uuid) => `${uuid}/${file.name}`))
        : called(
            () => key(context),
            (detail) =>
              serverFailure(
                `sendwich/client could not name the S3 object for ${file.name} with the key option of s3Upload: ${detail}. Return a non-empty object key such as "photos/${file.name}".`
              ),
            [
              keyOf,
              "it did not return a non-empty key of well-formed Unicode without . or .. segments, which a URL cannot carry",
            ]
          );

    return naming.pipe(
      Effect.map((name): Target<undefined> => ({
        confirm: () => Effect.succeed({ key: name }),
        key: name,
        partSize: partSizeOf(file.size),
        token: undefined,
      }))
    );
  };

  return {
    open: ({ context, target: { key: name }, toS3 }) => {
      const create: S3Request = {
        contentType: contentTypeOf(context.file.type),
        key: name,
        operation: "createMultipartUpload",
      };

      return signed(create, context).pipe(
        Effect.flatMap((request) => toS3(create, request)),
        Effect.flatMap(({ reply, url }) =>
          Effect.fromOption(tagOf("UploadId", reply.text)).pipe(
            Effect.mapError(() =>
              serverFailure(
                `S3 answered createMultipartUpload of ${placeOf(url)} without an UploadId. Check that ${signs(create)}.`
              )
            )
          )
        ),
        Effect.map((uploadId) => ({ token: undefined, uploadId }))
      );
    },
    sign: (request, _token, { context }) => signed(request, context),
    signProblem,
    signer,
    target,
    targets: Effect.fnUntraced(function* targets(input, files, known) {
      const named = yield* Effect.all(
        files.map((prepared) =>
          Effect.map(
            Option.match(known(prepared), {
              onNone: () => target(input, prepared),
              onSome: Effect.succeed,
            }),
            (found) => [prepared, found] as const
          )
        )
      );

      const clash = keyClash(
        named.map(
          ([{ file, relativePath }, found]) =>
            [{ name: file.name, relativePath }, found.key] as const
        ),
        "the key option of s3Upload"
      );

      if (Option.isSome(clash)) {
        return yield* failure({
          code: "bad_input",
          data: {
            code: "bad_input",
            detail: clash.value,
            message: userMessages.bad_input,
          },
          detail: clash.value,
          retryable: false,
        });
      }

      return named;
    }),
  };
};
