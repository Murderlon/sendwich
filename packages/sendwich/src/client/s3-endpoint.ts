import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { constVoid, pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  completeResponse,
  labelOf,
  openResponse,
  refusalBody,
  signResponse,
  startResponse,
} from "#protocol";
import type {
  CompleteRequest,
  OpenRequest,
  RefusalBody,
  SignRequest,
} from "#protocol/types";

import type { UploadFailure } from "./failure.js";
import { failure, messageOf, serverFailure } from "./failure.js";
import type { Authority, SignedOperation, Target } from "./s3-authority.js";
import { headerRecord, recordOption } from "./shared.js";
import type { PreparedFile } from "./strategy.js";
import type { Reply } from "./transport.js";
import { fetchUpload, placeOf, resolveUrl } from "./transport.js";
import type { S3EndpointObject, S3EndpointOptions } from "./types.js";

const headersProblem = (detail: string) =>
  serverFailure(
    `sendwich/client could not build the route's request headers from the headers option of s3Upload: ${detail}. Return an object of header names to string values.`
  );

const decodeStart = Schema.decodeUnknownResult(
  Schema.fromJsonString(startResponse)
);

const decodeSigned = Schema.decodeUnknownResult(
  Schema.fromJsonString(signResponse)
);

const decodeOpen = Schema.decodeUnknownResult(
  Schema.fromJsonString(openResponse)
);

const decodeComplete = Schema.decodeUnknownResult(
  Schema.fromJsonString(completeResponse)
);

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(refusalBody)
);

const spends = ({ code }: RefusalBody) =>
  code === "forbidden" || code === "not_stored";

const endpointRefusal = (
  refusal: Option.Option<RefusalBody>,
  reply: Reply,
  place: string
): UploadFailure =>
  Option.match(refusal, {
    onNone: () => {
      const retryable = reply.status === 429 || reply.status >= 500;

      return failure({
        code: "server",
        detail: retryable
          ? `The s3Handler route ${place} answered ${reply.status}. Try again later.`
          : `The s3Handler route ${place} answered ${reply.status} without a sendwich refusal. Check that the endpoint option of s3Upload points at an s3Handler route.`,
        retryable,
      });
    },
    onSome: (body) => {
      const { detail, message } = body;

      if (body.code === "forbidden" || body.code === "bad_input") {
        return failure(
          { code: body.code, data: body, detail, retryable: false },
          message
        );
      }

      return failure(
        body.code === "not_stored"
          ? { code: "server", detail, retryable: true }
          : { code: body.code, detail, retryable: false },
        message
      );
    },
  });

const claimOf = (prepared: PreparedFile<unknown>) => ({
  meta: prepared.meta,
  name: prepared.file.name,
  relativePath: prepared.relativePath,
  size: prepared.file.size,
  type: prepared.file.type,
});

const unsendable = (
  claims: readonly ReturnType<typeof claimOf>[],
  detail: string
) => {
  const unsent = claims.filter((claim) =>
    Result.isFailure(Result.try(() => JSON.stringify(claim)))
  );

  const [what, field] = Arr.isReadonlyArrayNonEmpty(unsent)
    ? [
        `the meta of ${unsent.map((claim) => labelOf(claim)).join(" and ")}`,
        "meta",
      ]
    : ["the input", "input"];

  return serverFailure(
    `sendwich/client could not send ${what} to the s3Handler route as JSON: ${detail}. Set ${field} to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.`
  );
};

const signMessage = (grant: string, request: SignedOperation): SignRequest => {
  if (request.operation === "uploadPart") {
    return {
      grant,
      operation: request.operation,
      partNumber: request.partNumber,
      type: "sign",
      uploadId: request.uploadId,
    };
  }

  if (request.operation === "putObject") {
    return { grant, operation: request.operation, type: "sign" };
  }

  return {
    grant,
    operation: request.operation,
    type: "sign",
    uploadId: request.uploadId,
  };
};

export const endpointAuthority = <Meta, Input>({
  credentials,
  endpoint,
  headers,
}: Pick<S3EndpointOptions, "credentials" | "endpoint" | "headers">): Authority<
  Meta,
  Input,
  string
> => {
  const signer = `the s3Handler route at ${endpoint}`;

  const routeHeaders = recordOption(headers, {}, headersProblem).pipe(
    Effect.flatMap((custom) =>
      headerRecord(headersProblem, custom, {
        "content-type": "application/json",
      })
    )
  );

  const post = Effect.fnUntraced(function* post<A, E>(
    sent: string,
    decode: (text: string) => Result.Result<A, E>,
    spent: Effect.Effect<void> = Effect.void
  ) {
    const url = yield* resolveUrl(endpoint, () =>
      serverFailure(
        `sendwich/client could not resolve the endpoint option of s3Upload, "${endpoint}", to a URL. Pass an absolute URL, or a path such as "/api/uploads" on a page served over http or https.`
      )
    );

    const reply = yield* fetchUpload({
      body: sent,
      credentials: credentials ?? "same-origin",
      headers: yield* routeHeaders,
      method: "POST",
      onLoaded: constVoid,
      stall: Option.none(),
      url,
    });

    if (reply.status < 200 || reply.status > 299) {
      const refusal = decodeRefusal(reply.text);

      if (Option.exists(refusal, spends)) {
        yield* spent;
      }

      return yield* endpointRefusal(refusal, reply, placeOf(url));
    }

    return yield* Effect.fromResult(decode(reply.text)).pipe(
      Effect.mapError(() =>
        serverFailure(
          `The s3Handler route ${placeOf(url)} answered with a body sendwich cannot read. Check that the endpoint option of s3Upload points at an s3Handler route from the same sendwich version.`
        )
      )
    );
  });

  const granted = Effect.fnUntraced(function* granted(
    input: Input,
    claimed: Arr.NonEmptyReadonlyArray<PreparedFile<Meta>>
  ) {
    const claims = claimed.map(claimOf);

    const sent = yield* Effect.try({
      catch: (cause) => unsendable(claims, messageOf(cause)),
      try: () =>
        JSON.stringify({
          files: claims,
          ...(input !== undefined && { input }),
          type: "start",
        }),
    });

    const answer = yield* post(sent, decodeStart);

    if (answer.files.length !== claimed.length) {
      return yield* serverFailure(
        `The s3Handler route ${endpoint} granted ${answer.files.length} files for a batch of ${claimed.length}. Check that the endpoint option of s3Upload points at an s3Handler route from the same sendwich version.`
      );
    }

    return pipe(
      answer.files,
      Arr.map(({ grant, key, partSize }): Target<string> => ({
        confirm: (forget) =>
          answer.complete
            ? post(
                JSON.stringify({
                  grant,
                  type: "complete",
                } satisfies CompleteRequest),
                decodeComplete,
                forget
              ).pipe(Effect.map(({ data }) => data))
            : Effect.succeed({ key, token: grant } satisfies S3EndpointObject),
        key,
        partSize,
        token: grant,
      }))
    );
  });

  return {
    open: ({ forget, target }) =>
      post(
        JSON.stringify({
          grant: target.token,
          type: "open",
        } satisfies OpenRequest),
        decodeOpen
      ).pipe(
        Effect.tapError(({ error }) =>
          error.code === "forbidden" ? forget : Effect.void
        ),
        Effect.map(({ grant, uploadId }) => ({ token: grant, uploadId }))
      ),
    sign: (request, grant, { forget }) =>
      post(JSON.stringify(signMessage(grant, request)), decodeSigned, forget),
    signProblem: (request) => (detail) =>
      serverFailure(
        `sendwich/client could not sign ${request.operation} of "${request.key}" through ${signer}: ${detail}. Check that the endpoint option of s3Upload points at an s3Handler route from the same sendwich version.`
      ),
    signer,
    target: (input, prepared) =>
      granted(input, [prepared]).pipe(Effect.map(Arr.headNonEmpty)),
    targets: Effect.fnUntraced(function* targets(input, files, known) {
      const unheld = files.filter((prepared) => Option.isNone(known(prepared)));

      return Arr.isReadonlyArrayNonEmpty(unheld)
        ? Arr.zip(unheld, yield* granted(input, unheld))
        : [];
    }),
  };
};
