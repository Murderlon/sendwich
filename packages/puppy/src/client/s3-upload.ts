import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { failure, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import { restrictionsOf } from "./restrictions.js";
import {
  called,
  hook,
  perFile,
  randomKey,
  restrictionFields,
} from "./shared.js";
import type { PreparedFile, Strategy } from "./strategy.js";
import type { Reply, UploadMethod } from "./transport.js";
import { placeOf, transportFor } from "./transport.js";
import type {
  S3Object,
  S3Request,
  S3UploadContext,
  S3UploadOptions,
  UploadError,
  UploadHandle,
} from "./types.js";

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    ...restrictionFields,
    key: Schema.optionalKey(hook),
    multipart: Schema.optionalKey(
      Schema.declare(Predicate.or(Predicate.isBoolean, Predicate.isFunction), {
        expected: "a boolean or a function",
      })
    ),
    sign: hook,
  })
);

const decodeSigned = Schema.decodeUnknownEffect(
  Schema.Struct({
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    url: Schema.URLFromString,
  })
);

const decodeKey = Schema.decodeUnknownEffect(Schema.NonEmptyString);

const decodeChoice = Schema.decodeUnknownEffect(Schema.Boolean);

type Operation = S3Request["operation"];

const operations = {
  abortMultipartUpload: {
    method: "DELETE",
    request: "a DELETE of the key with uploadId in the query",
    stalls: false,
  },
  completeMultipartUpload: {
    method: "POST",
    request: "a POST of the key with uploadId in the query",
    stalls: false,
  },
  createMultipartUpload: {
    method: "POST",
    request: "a POST of the key with uploads in the query",
    stalls: false,
  },
  putObject: { method: "PUT", request: "a PUT of the key", stalls: true },
  uploadPart: {
    method: "PUT",
    request: "a PUT of the key with partNumber and uploadId in the query",
    stalls: true,
  },
} satisfies Record<
  Operation,
  {
    readonly method: UploadMethod;
    readonly request: string;
    readonly stalls: boolean;
  }
>;

const signs = (operation: Operation) =>
  `the sign option signs ${operation} (${operations[operation].request})`;

const MiB = 1024 * 1024;

const partsOf = (size: number) => {
  const partSize = Math.max(5 * MiB, Math.ceil(size / 10_000));

  return Array.from({ length: Math.ceil(size / partSize) }, (_, index) => ({
    end: Math.min(size, (index + 1) * partSize),
    start: index * partSize,
  }));
};

const completion = (etags: readonly string[]) =>
  `<CompleteMultipartUpload>${etags
    .map(
      (etag, index) =>
        `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`
    )
    .join("")}</CompleteMultipartUpload>`;

type Refusal =
  | "busy"
  | "forbidden"
  | "gone"
  | "refused"
  | "timeout"
  | "too_large";

const refusalByCode = new Map<string, Refusal>([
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
]);

const refusalByStatus = (status: number): Refusal => {
  switch (status) {
    case 401:
    case 403: {
      return "forbidden";
    }

    case 408: {
      return "timeout";
    }

    case 413: {
      return "too_large";
    }

    default: {
      return status === 429 || status >= 500 ? "busy" : "refused";
    }
  }
};

const codeTag = /<Code>(?<text>[^<]+)<\/Code>/u;

const messageTag = /<Message>(?<text>[^<]+)<\/Message>/u;

const uploadIdTag = /<UploadId>(?<text>[^<]+)<\/UploadId>/u;

const xmlEntities = new Map([
  ["&amp;", "&"],
  ["&apos;", "'"],
  ["&gt;", ">"],
  ["&lt;", "<"],
  ["&quot;", '"'],
]);

const unescapeXml = (entity: string) => {
  const code = Number(`0${entity.slice(2, -1)}`);

  return entity[1] === "#" && code <= 0x10_ff_ff
    ? String.fromCodePoint(code)
    : (xmlEntities.get(entity) ?? entity);
};

const tagOf = (tag: RegExp, xml: string) =>
  Option.fromNullishOr(tag.exec(xml)?.groups?.text).pipe(
    Option.map((text) =>
      text.replaceAll(
        /&(?:amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/giu,
        unescapeXml
      )
    )
  );

const errorDocument = /^\s*(?:<\?xml[^>]*\?>\s*)?<Error[\s>]/u;

const completeResult = /<CompleteMultipartUploadResult[\s>/]/u;

const isRefused = ({ status, text }: Reply, operation: Operation) =>
  status < 200 ||
  status > 299 ||
  errorDocument.test(text) ||
  (operation === "completeMultipartUpload" && !completeResult.test(text));

const isGone = (reply: Reply, operation: Operation) =>
  isRefused(reply, operation) &&
  Option.getOrUndefined(tagOf(codeTag, reply.text)) === "NoSuchUpload";

type Said = (hint: string) => string;

const errorOf = {
  busy: (said: Said): UploadError => ({
    code: "server",
    message: said("Try again later."),
    retryable: true,
  }),
  forbidden: (said: Said, text: string, operation: Operation): UploadError => ({
    code: "forbidden",
    data: text,
    message: said(
      `Check that ${signs(operation)} with the headers it returns, using current credentials that may write to the bucket.`
    ),
    retryable: false,
  }),
  gone: (said: Said): UploadError => ({
    code: "server",
    message: said(
      "The multipart upload is gone, so the next attempt starts it over."
    ),
    retryable: true,
  }),
  refused: (said: Said, _text: string, operation: Operation): UploadError => ({
    code: "server",
    message: said(`Check that ${signs(operation)} in an existing bucket.`),
    retryable: false,
  }),
  timeout: (said: Said): UploadError => ({
    code: "timeout",
    message: said("Try again."),
    retryable: true,
  }),
  too_large: (said: Said): UploadError => ({
    code: "too_large",
    message: said(
      "Send a smaller file, or upload it in parts with the multipart option. One PUT to S3 takes at most 5 GB."
    ),
    retryable: false,
  }),
} satisfies Record<
  Refusal,
  (said: Said, text: string, operation: Operation) => UploadError
>;

const refusalOf = (
  { status, text }: Reply,
  url: URL,
  operation: Operation
): UploadError => {
  const code = tagOf(codeTag, text);

  const said = (hint: string) =>
    [
      `S3 refused the upload to ${placeOf(url)} with ${[status, ...Option.toArray(code)].join(" ")}.`,
      ...Option.toArray(tagOf(messageTag, text)),
      hint,
    ].join(" ");

  const refusal = code.pipe(
    Option.flatMap((name) => Option.fromUndefinedOr(refusalByCode.get(name))),
    Option.getOrElse(() => refusalByStatus(status))
  );

  return errorOf[refusal](said, text, operation);
};

const accepted =
  (request: S3Request) =>
  ({ reply, url }: { readonly reply: Reply; readonly url: URL }) =>
    isRefused(reply, request.operation)
      ? Effect.fail(failure(refusalOf(reply, url, request.operation)))
      : Effect.succeed({ reply, url });

const unreachable = (url: URL) =>
  failure({
    code: "network",
    message: `S3 at ${placeOf(url)} could not be reached. Check the connection, and that the bucket's CORS rules list this origin in AllowedOrigins and allow Content-Type and the headers the sign option returns in AllowedHeaders.`,
    retryable: true,
  });

const keyProblem = (name: string) => (detail: string) =>
  serverFailure(
    `puppy/client could not name the S3 object for ${name} with the key option of s3Upload: ${detail}. Return a non-empty object key such as "photos/${name}".`
  );

const signProblem = (operation: Operation, key: string) => (detail: string) =>
  serverFailure(
    `puppy/client could not sign ${operation} of "${key}" with the sign option of s3Upload: ${detail}. Return { url, headers } with the URL presigned for ${operations[operation].request}, and the headers it was signed with.`
  );

const choiceProblem = (name: string) => (detail: string) =>
  serverFailure(
    `puppy/client could not choose how to upload ${name} with the multipart option of s3Upload: ${detail}. Return true to upload the file in parts, or false to send it in one PUT.`
  );

const noUploadId = (url: URL) =>
  serverFailure(
    `S3 answered createMultipartUpload of ${placeOf(url)} without an UploadId. Check that ${signs("createMultipartUpload")}.`
  );

const noEtag = (url: URL, partNumber: number) =>
  serverFailure(
    `S3 stored part ${partNumber} of ${placeOf(url)}, but the browser could not read its ETag header. Add ETag to ExposeHeaders in the bucket's CORS rules.`
  );

interface Opened<Input> {
  readonly uploadId: string;
  readonly input: Input;
  readonly etags: readonly string[];
}

interface Held<Input> {
  readonly key: string;
  readonly opened: Ref.Ref<Option.Option<Opened<Input>>>;
}

interface Sending {
  readonly body: Blob | string;
  readonly headers: Readonly<Record<string, string>>;
  readonly onLoaded: (loaded: number) => void;
}

export const s3Upload = <
  Meta = Readonly<Record<string, never>>,
  Input = undefined,
>(
  options: S3UploadOptions<Meta, Input>
): UploadHandle<S3Object, Meta, Input> => {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(`puppy s3Upload options are not valid: ${issue.message}`)
    )
  );

  const transport = transportFor();
  const files = perFile<Held<Input>>();

  const { key, multipart, sign } = options;

  type Context = Omit<S3UploadContext<Meta, Input>, "signal">;

  const keyOf = (context: Context) => {
    const problem = keyProblem(context.file.name);

    return key === undefined
      ? randomKey.pipe(Effect.map((uuid) => `${uuid}/${context.file.name}`))
      : called(() => key(context), problem).pipe(
          Effect.flatMap((value) =>
            decodeKey(value).pipe(
              Effect.mapError(() =>
                problem("it did not return a non-empty string")
              )
            )
          )
        );
  };

  const heldOf = (prepared: PreparedFile<Meta>, context: Context) =>
    files.get(
      prepared,
      Effect.all({
        key: keyOf(context),
        opened: Ref.make(Option.none<Opened<Input>>()),
      })
    );

  const inParts = (file: File) => {
    if (file.size === 0) {
      return Effect.succeed(false);
    }

    if (multipart === undefined || Predicate.isBoolean(multipart)) {
      return Effect.succeed(multipart ?? file.size > 100 * MiB);
    }

    const problem = choiceProblem(file.name);

    return called(() => multipart(file), problem).pipe(
      Effect.flatMap((choice) =>
        decodeChoice(choice).pipe(
          Effect.mapError(() => problem("it did not return a boolean"))
        )
      )
    );
  };

  const signed = (
    request: S3Request,
    context: Context,
    base: Readonly<Record<string, string>>
  ) => {
    const problem = signProblem(request.operation, request.key);

    return called(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the sign option may answer with a value or a Promise
      (signal) => sign(request, { ...context, signal }),
      problem
    ).pipe(
      Effect.flatMap((answer) =>
        decodeSigned(answer).pipe(
          Effect.mapError(() =>
            problem(
              "it did not return an object with an absolute url and string header values"
            )
          )
        )
      ),
      Effect.flatMap(({ headers, url }) =>
        Effect.try({
          catch: () =>
            problem("a header name or value is not valid in an HTTP request"),
          try: () => {
            const all = new Headers(base);

            for (const [name, value] of Object.entries(headers ?? {})) {
              all.set(name, value);
            }

            return { headers: Object.fromEntries(all), url };
          },
        })
      )
    );
  };

  const exchange = Effect.fnUntraced(function* exchange(
    request: S3Request,
    context: Context,
    { body, headers: base, onLoaded }: Sending
  ) {
    const { method, stalls } = operations[request.operation];
    const { headers, url } = yield* signed(request, context, base);

    const reply = yield* transport({
      body,
      credentials: "omit",
      headers,
      method,
      onLoaded,
      stall: stalls ? Option.fromUndefinedOr(parsed.timeout) : Option.none(),
      url,
    }).pipe(
      Effect.mapError((cause) =>
        cause.error.code === "network" ? unreachable(url) : cause
      )
    );

    return { reply, url };
  });

  const uploadInParts = Effect.fnUntraced(function* uploadInParts(
    { key: objectKey, opened }: Held<Input>,
    context: Context,
    contentType: string,
    onLoaded: (loaded: number) => void
  ) {
    const send = (request: S3Request, sending: Sending) =>
      exchange(request, context, sending).pipe(
        Effect.tap(({ reply }) =>
          isGone(reply, request.operation)
            ? Ref.set(opened, Option.none())
            : Effect.void
        ),
        Effect.flatMap(accepted(request))
      );

    const create = send(
      { contentType, key: objectKey, operation: "createMultipartUpload" },
      {
        body: "",
        headers: { "content-type": contentType },
        onLoaded: constVoid,
      }
    ).pipe(
      Effect.flatMap(({ reply, url }) =>
        Option.match(tagOf(uploadIdTag, reply.text), {
          onNone: () => Effect.fail(noUploadId(url)),
          onSome: (uploadId) =>
            Effect.succeed({ etags: [], input: context.input, uploadId }),
        })
      ),
      Effect.tap((started) => Ref.set(opened, Option.some(started)))
    );

    const started = yield* Ref.get(opened).pipe(
      Effect.flatMap(
        Option.match({ onNone: () => create, onSome: Effect.succeed })
      )
    );

    const { uploadId } = started;
    const etags = [...started.etags];
    const parts = partsOf(context.file.size);

    onLoaded(parts[etags.length]?.start ?? context.file.size);

    for (const { end, start } of parts.slice(etags.length)) {
      const partNumber = etags.length + 1;

      const { reply, url } = yield* send(
        { key: objectKey, operation: "uploadPart", partNumber, uploadId },
        {
          body: context.file.slice(start, end),
          headers: {},
          onLoaded: (loaded) => {
            onLoaded(start + loaded);
          },
        }
      );

      const etag = reply.headers.get("etag");

      if (etag === null) {
        return yield* noEtag(url, partNumber);
      }

      etags.push(etag);
      yield* Ref.set(opened, Option.some({ ...started, etags: [...etags] }));
      onLoaded(end);
    }

    const { url } = yield* send(
      { key: objectKey, operation: "completeMultipartUpload", uploadId },
      {
        body: completion(etags),
        headers: { "content-type": "application/xml" },
        onLoaded: constVoid,
      }
    );

    return { key: objectKey, location: placeOf(url) };
  });

  const upload = Effect.fnUntraced(function* uploadFile(
    prepared: PreparedFile<Meta>,
    input: Input,
    onLoaded: (loaded: number) => void
  ) {
    const { file, meta } = prepared;
    const context: Context = { file, input, meta };
    const held = yield* heldOf(prepared, context);

    const contentType =
      file.type === "" ? "application/octet-stream" : file.type;

    if (Option.isSome(yield* Ref.get(held.opened)) || (yield* inParts(file))) {
      return yield* uploadInParts(held, context, contentType, onLoaded);
    }

    const request: S3Request = {
      contentType,
      key: held.key,
      operation: "putObject",
    };

    const { url } = yield* exchange(request, context, {
      body: file,
      headers: { "content-type": contentType },
      onLoaded,
    }).pipe(Effect.flatMap(accepted(request)));

    return { key: held.key, location: placeOf(url) };
  });

  const release = (prepared: PreparedFile<Meta>) =>
    Option.match(files.find(prepared), {
      onNone: () => Effect.void,
      onSome: ({ key: objectKey, opened }) =>
        Ref.getAndSet(opened, Option.none()).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: ({ input, uploadId }) =>
                exchange(
                  {
                    key: objectKey,
                    operation: "abortMultipartUpload",
                    uploadId,
                  },
                  { file: prepared.file, input, meta: prepared.meta },
                  { body: "", headers: {}, onLoaded: constVoid }
                ).pipe(Effect.ignore),
            })
          )
        ),
    });

  const strategy: Strategy<S3Object, Meta, Input> = {
    prepare: ({ files: batch, input }) =>
      Effect.succeed(
        new Map(
          batch.map((prepared) => [
            prepared.id,
            { run: (onLoaded) => upload(prepared, input, onLoaded) },
          ])
        )
      ),
    release,
    restrictions: restrictionsOf(parsed),
  };

  return looseHandle({
    attempts: 3,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
};
