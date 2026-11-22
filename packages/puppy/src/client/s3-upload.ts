import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { constVoid, pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type {
  CompleteRequest,
  OpenRequest,
  RefusalBody,
  S3Request,
  SignRequest,
} from "#protocol";
import {
  completeResponse,
  contentTypeOf,
  objectKey,
  openResponse,
  partSizeOf,
  partsOf,
  refusalBody,
  requestOf,
  restrictionsOf,
  signResponse,
  startResponse,
  tagOf,
} from "#protocol";

import type { UploadFailure } from "./failure.js";
import { failure, messageOf, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import {
  called,
  hook,
  perFile,
  randomKey,
  restrictionFields,
  stringRecord,
} from "./shared.js";
import type { Batch, PreparedFile, Strategy } from "./strategy.js";
import type { Reply } from "./transport.js";
import { fetchUpload, placeOf, resolveUrl, transportFor } from "./transport.js";
import type {
  S3EndpointObject,
  S3EndpointOptions,
  NoMeta,
  S3Object,
  S3Route,
  S3RouteInput,
  S3RouteMeta,
  S3RouteResult,
  S3SignOptions,
  S3UploadContext,
  UploadError,
  UploadHandle,
} from "./types.js";

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    ...restrictionFields,
    credentials: Schema.optionalKey(
      Schema.Literals(["include", "omit", "same-origin"])
    ),
    endpoint: Schema.optionalKey(Schema.NonEmptyString),
    headers: Schema.optionalKey(
      Schema.Union([Schema.Record(Schema.String, Schema.String), hook])
    ),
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

const headersProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build the route's request headers from the headers option of s3Upload: ${detail}. Return an object of header names to string values.`
  );

const signedRequest = Schema.Struct({
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  url: Schema.URLFromString,
});

const phraseOf = (request: S3Request) => {
  const { method, query } = requestOf(request);
  const names = Object.keys(query);

  const inQuery =
    names.length === 0 ? "" : ` with ${names.join(" and ")} in the query`;

  return `a ${method} of the key${inQuery}`;
};

const signsWith = (signer: string) => (request: S3Request) =>
  `${signer} signs ${request.operation} (${phraseOf(request)})`;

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

const refusals = {
  busy: { code: "server", hint: () => "Try again later.", retryable: true },
  forbidden: {
    code: "forbidden",
    hint: (signs) =>
      `Check that ${signs} with the headers it returns, using current credentials that may write to the bucket.`,
    retryable: false,
  },
  gone: {
    code: "server",
    hint: () =>
      "The multipart upload is gone, so the next attempt starts it over.",
    retryable: true,
  },
  refused: {
    code: "server",
    hint: (signs) => `Check that ${signs} in an existing bucket.`,
    retryable: false,
  },
  timeout: { code: "timeout", hint: () => "Try again.", retryable: true },
  too_large: {
    code: "too_large",
    hint: () =>
      "Send a smaller file, or upload it in parts with the multipart option. One PUT to S3 takes at most 5 GB.",
    retryable: false,
  },
} as const satisfies Record<
  string,
  {
    readonly code: UploadError["code"];
    readonly hint: (signs: string) => string;
    readonly retryable: boolean;
  }
>;

const refusalBy = new Map<number | string, keyof typeof refusals>([
  ["AccessDenied", "forbidden"],
  ["EntityTooLarge", "too_large"],
  ["ExpiredToken", "forbidden"],
  ["InternalError", "busy"],
  ["InvalidAccessKeyId", "forbidden"],
  ["NoSuchUpload", "gone"],
  ["RequestTimeout", "timeout"],
  ["ServiceUnavailable", "busy"],
  ["SignatureDoesNotMatch", "forbidden"],
  ["SlowDown", "busy"],
  [401, "forbidden"],
  [403, "forbidden"],
  [408, "timeout"],
  [413, "too_large"],
  [429, "busy"],
]);

const errorDocument = /^\s*(?:<\?xml[^>]*\?>\s*)?<Error[\s>]/u;

const completeResult = /<CompleteMultipartUploadResult[\s>/]/u;

const isRefused = (
  { status, text }: Reply,
  operation: S3Request["operation"]
) =>
  status < 200 ||
  status > 299 ||
  errorDocument.test(text) ||
  (operation === "completeMultipartUpload" && !completeResult.test(text));

const refusalOf = ({ status, text }: Reply, url: URL, signs: string) => {
  const code = tagOf("Code", text);

  const refusal = code.pipe(
    Option.flatMap((name) => Option.fromUndefinedOr(refusalBy.get(name))),
    Option.getOrElse(
      () => refusalBy.get(status) ?? (status >= 500 ? "busy" : "refused")
    )
  );

  const { hint, ...error } = refusals[refusal];

  const message = [
    `S3 refused the upload to ${placeOf(url)} with ${[status, ...Option.toArray(code)].join(" ")}.`,
    ...Option.toArray(tagOf("Message", text)),
    hint(signs),
  ].join(" ");

  return {
    error:
      error.code === "forbidden"
        ? { ...error, data: text, message }
        : { ...error, message },
    gone: refusal === "gone",
  };
};

interface Opened<Input> {
  readonly uploadId: string;
  readonly grant: Option.Option<string>;
  readonly input: Input;
  readonly etags: readonly string[];
}

type Stage<Input> =
  | { readonly step: "fresh" }
  | { readonly step: "open"; readonly opened: Opened<Input> }
  | { readonly step: "stored" };

const fresh = { step: "fresh" } as const;

const stored = { step: "stored" } as const;

interface Granted {
  readonly key: string;
  readonly grant: Option.Option<string>;
  readonly partSize: number;
  readonly confirms: boolean;
}

interface Held<Input> extends Granted {
  readonly stage: Ref.Ref<Stage<Input>>;
  readonly forget: Effect.Effect<void>;
}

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
): UploadError =>
  Option.match(refusal, {
    onNone: (): UploadError => {
      const retryable = reply.status === 429 || reply.status >= 500;

      return {
        code: "server",
        message: retryable
          ? `The s3Handler route ${place} answered ${reply.status}. Try again later.`
          : `The s3Handler route ${place} answered ${reply.status} without a puppy refusal. Check that the endpoint option of s3Upload points at an s3Handler route.`,
        retryable,
      };
    },
    onSome: (body): UploadError => {
      if (body.code === "forbidden" || body.code === "bad_input") {
        return {
          code: body.code,
          data: body,
          message: body.message,
          retryable: false,
        };
      }

      return body.code === "not_stored"
        ? { code: "server", message: body.message, retryable: true }
        : { code: body.code, message: body.message, retryable: false };
    },
  });

const labelOf = ({ file, relativePath }: PreparedFile<unknown>) =>
  relativePath ?? file.name;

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
        `the meta of ${unsent.map(({ name, relativePath }) => relativePath ?? name).join(" and ")}`,
        "meta",
      ]
    : ["the input", "input"];

  return serverFailure(
    `puppy/client could not send ${what} to the s3Handler route as JSON: ${detail}. Set ${field} to values JSON carries, such as strings, numbers, booleans, arrays and plain objects.`
  );
};

type SignedOperation = Exclude<
  S3Request,
  { readonly operation: "createMultipartUpload" }
>;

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

const objectOf = ({ grant, key }: Granted): S3Object =>
  Option.match(grant, {
    onNone: (): S3Object => ({ key }),
    onSome: (token): S3EndpointObject => ({ key, token }),
  });

export function s3Upload<
  Route extends S3Route = S3Route<undefined, unknown, never>,
  Meta = S3RouteMeta<Route>,
>(
  options: S3EndpointOptions
): UploadHandle<S3RouteResult<Route>, Meta, S3RouteInput<Route>>;
export function s3Upload<Meta = NoMeta, Input = undefined>(
  options: S3SignOptions<Meta, Input>
): UploadHandle<S3Object, Meta, Input>;
export function s3Upload<Meta, Input>(
  options: S3SignOptions<Meta, Input> | S3EndpointOptions
): UploadHandle<unknown, Meta, Input> {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(`puppy s3Upload options are not valid: ${issue.message}`)
    )
  );

  const transport = transportFor();
  const files = perFile<Held<Input>>();

  const { multipart } = options;

  type Context = Omit<S3UploadContext<Meta, Input>, "signal">;

  const signer =
    options.endpoint === undefined
      ? "the sign option"
      : `the s3Handler route at ${options.endpoint}`;

  const signs = signsWith(signer);

  const signProblem = (request: S3Request) => (detail: string) =>
    serverFailure(
      options.endpoint === undefined
        ? `puppy/client could not sign ${request.operation} of "${request.key}" with the sign option of s3Upload: ${detail}. Return { url, headers } with the URL presigned for ${phraseOf(request)}, and the headers it was signed with.`
        : `puppy/client could not sign ${request.operation} of "${request.key}" through ${signer}: ${detail}. Check that the endpoint option of s3Upload points at an s3Handler route from the same puppy version.`
    );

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
          `puppy/client could not choose how to upload ${file.name} with the multipart option of s3Upload: ${detail}. Return true to upload the file in parts, or false to send it in one PUT.`
        ),
      [Schema.Boolean, "it did not return a boolean"]
    );
  };

  const routeHeaders = Effect.suspend(() => {
    const { headers } = options;

    return (
      Predicate.isFunction(headers)
        ? called((signal) => headers({ signal }), headersProblem, stringRecord)
        : Effect.succeed(headers ?? {})
    ).pipe(
      Effect.flatMap((custom) =>
        Effect.try({
          catch: () =>
            headersProblem(
              "a header name or value is not valid in an HTTP request"
            ),
          try: () => {
            const sent = new Headers(custom);

            sent.set("content-type", "application/json");

            return Object.fromEntries(sent);
          },
        })
      )
    );
  });

  const post = Effect.fnUntraced(function* post<A, E>(
    endpoint: string,
    sent: string,
    decode: (text: string) => Result.Result<A, E>,
    spent: Effect.Effect<void> = Effect.void
  ) {
    const url = yield* resolveUrl(endpoint, () =>
      serverFailure(
        `puppy/client could not resolve the endpoint option of s3Upload, "${endpoint}", to a URL. Pass an absolute URL, or a path such as "/api/uploads" on a page served over http or https.`
      )
    );

    const reply = yield* fetchUpload({
      body: sent,
      credentials: parsed.credentials ?? "same-origin",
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

      return yield* failure(endpointRefusal(refusal, reply, placeOf(url)));
    }

    return yield* Effect.fromResult(decode(reply.text)).pipe(
      Effect.mapError(() =>
        serverFailure(
          `The s3Handler route ${placeOf(url)} answered with a body puppy cannot read. Check that the endpoint option of s3Upload points at an s3Handler route from the same puppy version.`
        )
      )
    );
  });

  const signWith = (
    held: Held<Input>,
    grant: Option.Option<string>,
    request: S3Request,
    context: Context
  ) => {
    if (options.endpoint !== undefined) {
      if (request.operation === "createMultipartUpload") {
        return Effect.die(
          new Error("puppy/client opens multipart uploads through the route")
        );
      }

      return post(
        options.endpoint,
        JSON.stringify(
          signMessage(
            Option.getOrElse(grant, () => ""),
            request
          )
        ),
        decodeSigned,
        held.forget
      );
    }

    const { sign } = options;

    return called(
      (signal) => sign(request, { ...context, signal }),
      signProblem(request),
      [
        signedRequest,
        "it did not return an object with an absolute url and string header values",
      ]
    );
  };

  const send = Effect.fnUntraced(function* send(
    held: Held<Input>,
    grant: Option.Option<string>,
    request: S3Request,
    context: Context,
    body: Blob | string,
    onLoaded: (loaded: number) => void = constVoid
  ) {
    const { headers: signedHeaders, url } = yield* signWith(
      held,
      grant,
      request,
      context
    );

    const headers = yield* Effect.try({
      catch: () =>
        signProblem(request)(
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
        : Option.fromUndefinedOr(parsed.timeout),
      url,
    }).pipe(
      Effect.mapError((cause) =>
        cause.error.code === "network"
          ? failure({
              code: "network",
              message: `S3 at ${placeOf(url)} could not be reached. Check the connection, and that the bucket's CORS rules list this origin in AllowedOrigins and allow Content-Type and the headers ${signer} returns in AllowedHeaders.`,
              retryable: true,
            })
          : cause
      )
    );

    if (isRefused(reply, request.operation)) {
      const { error, gone } = refusalOf(reply, url, signs(request));

      if (gone) {
        yield* Ref.set(held.stage, fresh);
      }

      return yield* failure(error);
    }

    return { reply, url };
  });

  const hold = (
    prepared: PreparedFile<Meta>,
    make: Effect.Effect<Granted, UploadFailure>
  ) =>
    files.get(
      prepared,
      Effect.all({
        made: make,
        stage: Ref.make<Stage<Input>>(fresh),
      }).pipe(
        Effect.map(({ made, stage }): Held<Input> => ({
          ...made,
          forget: files.forget(prepared),
          stage,
        }))
      )
    );

  const store = Effect.fnUntraced(function* store(
    prepared: PreparedFile<Meta>,
    held: Held<Input>,
    input: Input,
    onLoaded: (loaded: number) => void
  ) {
    const { file, meta, relativePath } = prepared;
    const context: Context = { file, input, meta, relativePath };
    const stage = yield* Ref.get(held.stage);
    const contentType = contentTypeOf(file.type);

    if (stage.step === "fresh" && !(yield* inParts(file))) {
      return yield* send(
        held,
        held.grant,
        { contentType, key: held.key, operation: "putObject" },
        context,
        file,
        onLoaded
      );
    }

    const create: S3Request = {
      contentType,
      key: held.key,
      operation: "createMultipartUpload",
    };

    const opened = (endpoint: string) =>
      post(
        endpoint,
        JSON.stringify({
          grant: Option.getOrElse(held.grant, () => ""),
          type: "open",
        } satisfies OpenRequest),
        decodeOpen
      ).pipe(
        Effect.tapError(({ error }) =>
          error.code === "forbidden" ? held.forget : Effect.void
        ),
        Effect.map(({ grant, uploadId }) => ({
          grant: Option.some(grant),
          uploadId,
        }))
      );

    const created = send(held, held.grant, create, context, "").pipe(
      Effect.flatMap(({ reply, url }) =>
        Effect.fromOption(tagOf("UploadId", reply.text)).pipe(
          Effect.mapError(() =>
            serverFailure(
              `S3 answered createMultipartUpload of ${placeOf(url)} without an UploadId. Check that ${signs(create)}.`
            )
          )
        )
      ),
      Effect.map((uploadId) => ({ grant: Option.none<string>(), uploadId }))
    );

    const started: Opened<Input> =
      stage.step === "open"
        ? stage.opened
        : yield* (
            options.endpoint === undefined ? created : opened(options.endpoint)
          ).pipe(
            Effect.map(({ grant, uploadId }) => ({
              etags: [],
              grant,
              input,
              uploadId,
            })),
            Effect.tap((begun) =>
              Ref.set(held.stage, { opened: begun, step: "open" })
            )
          );

    const { uploadId } = started;
    const etags = [...started.etags];
    const parts = partsOf(file.size, held.partSize);

    onLoaded(parts[etags.length]?.start ?? file.size);

    for (const { end, start } of parts.slice(etags.length)) {
      const partNumber = etags.length + 1;

      const { reply, url } = yield* send(
        held,
        started.grant,
        { key: held.key, operation: "uploadPart", partNumber, uploadId },
        context,
        file.slice(start, end),
        (loaded) => {
          onLoaded(start + loaded);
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
      onLoaded(end);
    }

    return yield* send(
      held,
      started.grant,
      { key: held.key, operation: "completeMultipartUpload", uploadId },
      context,
      completion(etags)
    );
  });

  const confirmed = (
    held: Held<Input>
  ): Effect.Effect<unknown, UploadFailure> => {
    if (
      options.endpoint === undefined ||
      Option.isNone(held.grant) ||
      !held.confirms
    ) {
      return Effect.succeed(objectOf(held));
    }

    return post(
      options.endpoint,
      JSON.stringify({
        grant: held.grant.value,
        type: "complete",
      } satisfies CompleteRequest),
      decodeComplete,
      held.forget
    ).pipe(Effect.map(({ data }) => data));
  };

  const upload = Effect.fnUntraced(function* uploadFile(
    prepared: PreparedFile<Meta>,
    held: Held<Input>,
    input: Input,
    onLoaded: (loaded: number) => void
  ) {
    if ((yield* Ref.get(held.stage)).step !== "stored") {
      yield* store(prepared, held, input, onLoaded);
      yield* Ref.set(held.stage, stored);
    }

    onLoaded(prepared.file.size);

    return yield* confirmed(held);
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
      const { grant, input, uploadId } = stage.opened;

      yield* send(
        held.value,
        grant,
        { key: held.value.key, operation: "abortMultipartUpload", uploadId },
        {
          file: prepared.file,
          input,
          meta: prepared.meta,
          relativePath: prepared.relativePath,
        },
        ""
      ).pipe(Effect.ignore);
    }
  });

  const plansOf = (
    { files: batch, input }: Batch<Meta, Input>,
    grant: (
      prepared: PreparedFile<Meta>
    ) => Effect.Effect<Granted, UploadFailure>
  ) =>
    new Map(
      batch.map(
        (prepared) =>
          [
            prepared.id,
            {
              run: (onLoaded: (loaded: number) => void) =>
                hold(prepared, grant(prepared)).pipe(
                  Effect.flatMap((held) =>
                    upload(prepared, held, input, onLoaded)
                  )
                ),
            },
          ] as const
      )
    );

  const named = (input: Input) => (prepared: PreparedFile<Meta>) => {
    const { key } = options;

    const context: Context = {
      file: prepared.file,
      input,
      meta: prepared.meta,
      relativePath: prepared.relativePath,
    };

    const naming =
      key === undefined
        ? randomKey.pipe(Effect.map((uuid) => `${uuid}/${prepared.file.name}`))
        : called(
            () => key(context),
            (detail) =>
              serverFailure(
                `puppy/client could not name the S3 object for ${prepared.file.name} with the key option of s3Upload: ${detail}. Return a non-empty object key such as "photos/${prepared.file.name}".`
              ),
            [
              objectKey,
              "it did not return a non-empty key of well-formed Unicode without . or .. segments, which a URL cannot carry",
            ]
          );

    return naming.pipe(
      Effect.map((name): Granted => ({
        confirms: false,
        grant: Option.none(),
        key: name,
        partSize: partSizeOf(prepared.file.size),
      }))
    );
  };

  const granted = Effect.fnUntraced(function* granted(
    endpoint: string,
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

    const answer = yield* post(endpoint, sent, decodeStart);

    if (answer.files.length !== claimed.length) {
      return yield* serverFailure(
        `The s3Handler route ${endpoint} granted ${answer.files.length} files for a batch of ${claimed.length}. Check that the endpoint option of s3Upload points at an s3Handler route from the same puppy version.`
      );
    }

    return pipe(
      answer.files,
      Arr.map((file): Granted => ({
        confirms: answer.complete,
        grant: Option.some(file.grant),
        key: file.key,
        partSize: file.partSize,
      }))
    );
  });

  const grantedPlans = Effect.fnUntraced(function* grantedPlans(
    endpoint: string,
    batch: Batch<Meta, Input>
  ) {
    const unheld = batch.files.filter((prepared) =>
      Option.isNone(files.find(prepared))
    );

    if (Arr.isReadonlyArrayNonEmpty(unheld)) {
      const grants = yield* granted(endpoint, batch.input, unheld);

      for (const [prepared, grant] of Arr.zip(unheld, grants)) {
        yield* hold(prepared, Effect.succeed(grant));
      }
    }

    return plansOf(batch, (prepared) =>
      granted(endpoint, batch.input, [prepared]).pipe(
        Effect.map(Arr.headNonEmpty)
      )
    );
  });

  const namedPlans = Effect.fnUntraced(function* namedPlans(
    batch: Batch<Meta, Input>
  ) {
    const name = named(batch.input);

    const keyed = yield* Effect.all(
      batch.files.map((prepared) =>
        Option.match(files.find(prepared), {
          onNone: () =>
            name(prepared).pipe(
              Effect.map((target) => ({ prepared, target, unheld: true }))
            ),
          onSome: (held) =>
            Effect.succeed({ prepared, target: held, unheld: false }),
        })
      )
    );

    const firstByKey = new Map<string, PreparedFile<Meta>>();

    for (const { prepared, target } of keyed) {
      const first = firstByKey.get(target.key);

      if (first !== undefined) {
        const labels = [labelOf(first), labelOf(prepared)];

        return yield* failure({
          code: "bad_input",
          data: { files: labels, key: target.key },
          message: `${labels.join(" and ")} would both upload to the key "${target.key}", so one would overwrite the other. Return a key from the key option of s3Upload that includes the file's relativePath or a random id, so each file in a batch gets its own key.`,
          retryable: false,
        });
      }

      firstByKey.set(target.key, prepared);
    }

    for (const { prepared, target, unheld } of keyed) {
      if (unheld) {
        yield* hold(prepared, Effect.succeed(target));
      }
    }

    return plansOf(batch, name);
  });

  const strategy: Strategy<unknown, Meta, Input> = {
    prepare: (batch) =>
      options.endpoint === undefined
        ? namedPlans(batch)
        : grantedPlans(options.endpoint, batch),
    release,
    restrictions: restrictionsOf(parsed),
  };

  return looseHandle({
    attempts: 3,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
}
