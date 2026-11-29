import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { contentTypeOf, partsOf, requestOf, restrictionsOf } from "#protocol";
import type { Restrictions } from "#protocol";
import type { S3Request } from "#protocol/types";

import type { UploadFailure } from "./failure.js";
import { failure, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import type {
  Authority,
  S3Context,
  SignedOperation,
  SignedRequest,
  Target,
} from "./s3-authority.js";
import { signsWith } from "./s3-authority.js";
import { endpointAuthority } from "./s3-endpoint.js";
import { isRefused, s3RefusalOf } from "./s3-refusal.js";
import { signAuthority } from "./s3-sign.js";
import {
  called,
  hook,
  perFile,
  requestFields,
  restrictionFields,
} from "./shared.js";
import type { Batch, PreparedFile, Report, Strategy } from "./strategy.js";
import { placeOf, transportFor } from "./transport.js";
import type {
  NoMeta,
  S3EndpointOptions,
  S3Object,
  S3Route,
  S3RouteInput,
  S3RouteMeta,
  S3RouteResult,
  S3SignOptions,
  UploadHandle,
} from "./types.js";

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    ...restrictionFields,
    ...requestFields,
    endpoint: Schema.optionalKey(Schema.NonEmptyString),
    key: Schema.optionalKey(hook),
    multipart: Schema.optionalKey(
      Schema.declare(Predicate.or(Predicate.isBoolean, Predicate.isFunction), {
        expected: "a boolean or a function",
      })
    ),
    sign: Schema.optionalKey(hook),
  }).check(
    Schema.makeFilter(({ credentials, endpoint, headers, key, sign }) => {
      if (endpoint === undefined) {
        if (sign === undefined) {
          return "pass endpoint, the URL of an s3Handler route, or sign, to presign each S3 request yourself";
        }

        return (
          (headers === undefined && credentials === undefined) ||
          "leave headers and credentials out with sign, because they go only to an s3Handler route, and sign returns the headers of each S3 request"
        );
      }

      if (sign !== undefined) {
        return "pass endpoint or sign, not both";
      }

      return (
        key === undefined ||
        "leave key out with endpoint, because the authorize function of the s3Handler route names each object"
      );
    })
  )
);

const headersOf = (
  request: S3Request,
  signed: Readonly<Record<string, string>> = {}
) => {
  const headers = new Headers();

  if ("contentType" in request) {
    headers.set("content-type", request.contentType);
  } else if (request.operation === "completeMultipartUpload") {
    headers.set("content-type", "application/xml");
  }

  for (const [name, value] of Object.entries(signed)) {
    headers.set(name, value);
  }

  return Object.fromEntries(headers);
};

const MiB = 1024 * 1024;

const completion = (etags: readonly string[]) =>
  `<CompleteMultipartUpload>${etags
    .map(
      (etag, index) =>
        `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`
    )
    .join("")}</CompleteMultipartUpload>`;

interface Opened<Input, Token> {
  readonly uploadId: string;
  readonly token: Token;
  readonly input: Input;
  readonly etags: readonly string[];
}

type Stage<Input, Token> =
  | { readonly step: "fresh" }
  | { readonly step: "open"; readonly opened: Opened<Input, Token> }
  | { readonly step: "stored" };

const fresh = { step: "fresh" } as const;

const stored = { step: "stored" } as const;

interface Held<Input, Token> extends Target<Token> {
  readonly stage: Ref.Ref<Stage<Input, Token>>;
  readonly forget: Effect.Effect<void>;
}

interface Settings {
  readonly multipart: S3SignOptions<unknown, unknown>["multipart"];
  readonly timeout: number | undefined;
  readonly restrictions: Restrictions;
}

const contextOf = <Meta, Input>(
  { file, meta, relativePath }: PreparedFile<Meta>,
  input: Input
): S3Context<Meta, Input> => ({ file, input, meta, relativePath });

const s3Strategy = <Meta, Input, Token>(
  authority: Authority<Meta, Input, Token>,
  { multipart, restrictions, timeout }: Settings
): Strategy<unknown, Meta, Input> => {
  const transport = transportFor();
  const files = perFile<Held<Input, Token>>();
  const { signer } = authority;
  const signs = signsWith(signer);

  const inParts = (file: File) => {
    if (file.size === 0) {
      return Effect.succeed(false);
    }

    if (multipart === undefined || Predicate.isBoolean(multipart)) {
      return Effect.succeed(multipart ?? file.size > 100 * MiB);
    }

    return called(
      () => multipart(file),
      (detail) =>
        serverFailure(
          `sendwich/client could not choose how to upload ${file.name} with the multipart option of s3Upload: ${detail}. Return true to upload the file in parts, or false to send it in one PUT.`
        ),
      [Schema.Boolean, "it did not return a boolean"]
    );
  };

  const toS3 = Effect.fnUntraced(function* toS3(
    held: Held<Input, Token>,
    request: S3Request,
    { headers: signedHeaders, url }: SignedRequest,
    body: Blob | string,
    onLoaded: (loaded: number) => void = constVoid
  ) {
    const headers = yield* Effect.try({
      catch: () =>
        authority.signProblem(request)(
          "a header name or value is not valid in an HTTP request"
        ),
      try: () => headersOf(request, signedHeaders),
    });

    const reply = yield* transport({
      body,
      credentials: "omit",
      headers,
      method: requestOf(request).method,
      onLoaded,
      stall: Predicate.isString(body)
        ? Option.none()
        : Option.fromUndefinedOr(timeout),
      url,
    }).pipe(
      Effect.mapError((cause) =>
        cause.error.code === "network"
          ? failure({
              code: "network",
              detail: `S3 at ${placeOf(url)} could not be reached. Check the connection, and that the bucket's CORS rules list this origin in AllowedOrigins and allow Content-Type and the headers ${signer} returns in AllowedHeaders.`,
              retryable: true,
            })
          : cause
      )
    );

    if (isRefused(reply, request.operation)) {
      const { facts, gone } = s3RefusalOf(reply, url, signs(request));

      if (gone) {
        yield* Ref.set(held.stage, fresh);
      }

      return yield* failure(facts);
    }

    return { reply, url };
  });

  const send = (
    held: Held<Input, Token>,
    token: Token,
    request: SignedOperation,
    context: S3Context<Meta, Input>,
    body: Blob | string,
    onLoaded?: (loaded: number) => void
  ) =>
    authority
      .sign(request, token, { context, forget: held.forget })
      .pipe(
        Effect.flatMap((signed) => toS3(held, request, signed, body, onLoaded))
      );

  const hold = (
    prepared: PreparedFile<Meta>,
    make: Effect.Effect<Target<Token>, UploadFailure>
  ) =>
    files.get(
      prepared,
      Effect.all({
        made: make,
        stage: Ref.make<Stage<Input, Token>>(fresh),
      }).pipe(
        Effect.map(({ made, stage }): Held<Input, Token> => ({
          ...made,
          forget: files.forget(prepared),
          stage,
        }))
      )
    );

  const store = Effect.fnUntraced(function* store(
    prepared: PreparedFile<Meta>,
    held: Held<Input, Token>,
    input: Input,
    report: Report
  ) {
    const { file } = prepared;
    const context = contextOf(prepared, input);
    const stage = yield* Ref.get(held.stage);

    if (stage.step === "fresh" && !(yield* inParts(file))) {
      return yield* send(
        held,
        held.token,
        {
          contentType: contentTypeOf(file.type),
          key: held.key,
          operation: "putObject",
        },
        context,
        file,
        report.loaded
      );
    }

    const started: Opened<Input, Token> =
      stage.step === "open"
        ? stage.opened
        : yield* authority
            .open({
              context,
              forget: held.forget,
              target: held,
              toS3: (request, signed) => toS3(held, request, signed, ""),
            })
            .pipe(
              Effect.map(({ token, uploadId }) => ({
                etags: [],
                input,
                token,
                uploadId,
              })),
              Effect.tap((begun) =>
                Ref.set(held.stage, { opened: begun, step: "open" })
              )
            );

    const { uploadId } = started;
    const etags = [...started.etags];
    const parts = partsOf(file.size, held.partSize);

    report.resumed(parts[etags.length]?.start ?? file.size);

    for (const { end, start } of parts.slice(etags.length)) {
      const partNumber = etags.length + 1;

      const { reply, url } = yield* send(
        held,
        started.token,
        { key: held.key, operation: "uploadPart", partNumber, uploadId },
        context,
        file.slice(start, end),
        (loaded) => {
          report.loaded(start + loaded);
        }
      );

      const etag = reply.headers.get("etag");

      if (etag === null) {
        return yield* serverFailure(
          `S3 stored part ${partNumber} of ${placeOf(url)}, but the browser could not read its ETag header. Add ETag to ExposeHeaders in the bucket's CORS rules.`
        );
      }

      etags.push(etag);
      yield* Ref.set(held.stage, {
        opened: { ...started, etags: [...etags] },
        step: "open",
      });
      report.loaded(end);
    }

    return yield* send(
      held,
      started.token,
      { key: held.key, operation: "completeMultipartUpload", uploadId },
      context,
      completion(etags)
    );
  });

  const upload = Effect.fnUntraced(function* uploadFile(
    prepared: PreparedFile<Meta>,
    held: Held<Input, Token>,
    input: Input,
    report: Report
  ) {
    if ((yield* Ref.get(held.stage)).step === "stored") {
      report.resumed(prepared.file.size);
    } else {
      yield* store(prepared, held, input, report);
      yield* Ref.set(held.stage, stored);
      report.loaded(prepared.file.size);
    }

    return yield* held.confirm(held.forget);
  });

  const release = Effect.fnUntraced(function* release(
    prepared: PreparedFile<Meta>
  ) {
    const held = files.find(prepared);

    if (Option.isNone(held)) {
      return;
    }

    const stage = yield* Ref.getAndUpdate(held.value.stage, (now) =>
      now.step === "open" ? fresh : now
    );

    if (stage.step === "open") {
      const { input, token, uploadId } = stage.opened;

      yield* send(
        held.value,
        token,
        { key: held.value.key, operation: "abortMultipartUpload", uploadId },
        contextOf(prepared, input),
        ""
      ).pipe(Effect.ignore);
    }
  });

  const prepare = Effect.fnUntraced(function* prepare({
    files: batch,
    input,
  }: Batch<Meta, Input>) {
    const targets = yield* authority.targets(input, batch, files.find);

    yield* Effect.all(
      targets.map(([prepared, target]) =>
        hold(prepared, Effect.succeed(target))
      )
    );

    return new Map(
      batch.map(
        (prepared) =>
          [
            prepared.id,
            {
              run: (report: Report) =>
                hold(prepared, authority.target(input, prepared)).pipe(
                  Effect.flatMap((held) =>
                    upload(prepared, held, input, report)
                  )
                ),
            },
          ] as const
      )
    );
  });

  return { prepare, release, restrictions, resumable: false };
};

export function s3Upload<
  Route extends S3Route = S3Route<undefined, unknown, never>,
>(
  options: S3EndpointOptions
): UploadHandle<S3RouteResult<Route>, S3RouteMeta<Route>, S3RouteInput<Route>>;
export function s3Upload<Meta = NoMeta, Input = undefined>(
  options: S3SignOptions<Meta, Input>
): UploadHandle<S3Object, Meta, Input>;
export function s3Upload<Meta, Input>(
  options: S3SignOptions<Meta, Input> | S3EndpointOptions
): UploadHandle<S3Object, Meta, Input> | UploadHandle<unknown, Meta, Input> {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `sendwich s3Upload options are not valid: ${issue.message}`
        )
    )
  );

  const settings: Settings = {
    multipart: options.multipart,
    restrictions: restrictionsOf(parsed),
    timeout: parsed.timeout,
  };

  const strategy =
    options.sign === undefined
      ? s3Strategy(endpointAuthority<Meta, Input>(options), settings)
      : s3Strategy(signAuthority(options), settings);

  return looseHandle({
    attempts: 3,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
}
