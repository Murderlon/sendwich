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

const signedRequest = Schema.Struct({
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  url: Schema.URLFromString,
});

interface RequestLine {
  readonly method: UploadMethod;
  readonly query: Readonly<Record<string, string>>;
}

const methods = {
  abortMultipartUpload: "DELETE",
  completeMultipartUpload: "POST",
  createMultipartUpload: "POST",
  putObject: "PUT",
  uploadPart: "PUT",
} satisfies Record<S3Request["operation"], UploadMethod>;

export const requestOf = (request: S3Request): RequestLine => ({
  method: methods[request.operation],
  query: {
    ...(request.operation === "createMultipartUpload" && { uploads: "" }),
    ...("partNumber" in request && {
      partNumber: String(request.partNumber),
    }),
    ...("uploadId" in request && { uploadId: request.uploadId }),
  },
});

const phraseOf = (request: S3Request) => {
  const { method, query } = requestOf(request);
  const names = Object.keys(query);

  const inQuery =
    names.length === 0 ? "" : ` with ${names.join(" and ")} in the query`;

  return `a ${method} of the key${inQuery}`;
};

const signs = (request: S3Request) =>
  `the sign option signs ${request.operation} (${phraseOf(request)})`;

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

const refusals = {
  busy: { code: "server", hint: () => "Try again later.", retryable: true },
  forbidden: {
    code: "forbidden",
    hint: (request) =>
      `Check that ${signs(request)} with the headers it returns, using current credentials that may write to the bucket.`,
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
    hint: (request) => `Check that ${signs(request)} in an existing bucket.`,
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
    readonly hint: (request: S3Request) => string;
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

const tagOf = (name: string, xml: string) =>
  Option.fromNullishOr(
    new RegExp(`<${name}>(?<text>[^<]+)</${name}>`, "u").exec(xml)?.groups?.text
  ).pipe(
    Option.map((text) =>
      text.replaceAll(
        /&(?:amp|apos|gt|lt|quot|#\d+|#x[\da-f]+);/giu,
        unescapeXml
      )
    )
  );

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

const objectKey = Schema.NonEmptyString.check(
  Schema.makeFilter((key) =>
    key.split("/").every((segment) => segment !== "." && segment !== "..")
  )
);

const refusalOf = ({ status, text }: Reply, url: URL, request: S3Request) => {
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
    hint(request),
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
  readonly input: Input;
  readonly etags: readonly string[];
}

interface Held<Input> {
  readonly key: string;
  readonly opened: Ref.Ref<Option.Option<Opened<Input>>>;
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
    const { name } = context.file;

    return key === undefined
      ? randomKey.pipe(Effect.map((uuid) => `${uuid}/${name}`))
      : called(
          () => key(context),
          (detail) =>
            serverFailure(
              `puppy/client could not name the S3 object for ${name} with the key option of s3Upload: ${detail}. Return a non-empty object key such as "photos/${name}".`
            ),
          [
            objectKey,
            "it did not return a non-empty key without . or .. segments, which a URL cannot carry",
          ]
        );
  };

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

  const send = Effect.fnUntraced(function* send(
    { opened }: Held<Input>,
    request: S3Request,
    context: Context,
    body: Blob | string,
    onLoaded: (loaded: number) => void = constVoid
  ) {
    const problem = (detail: string) =>
      serverFailure(
        `puppy/client could not sign ${request.operation} of "${request.key}" with the sign option of s3Upload: ${detail}. Return { url, headers } with the URL presigned for ${phraseOf(request)}, and the headers it was signed with.`
      );

    const { headers: signedHeaders, url } = yield* called(
      // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the sign option may answer with a value or a Promise
      (signal) => sign(request, { ...context, signal }),
      problem,
      [
        signedRequest,
        "it did not return an object with an absolute url and string header values",
      ]
    );

    const headers = yield* Effect.try({
      catch: () =>
        problem("a header name or value is not valid in an HTTP request"),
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
              message: `S3 at ${placeOf(url)} could not be reached. Check the connection, and that the bucket's CORS rules list this origin in AllowedOrigins and allow Content-Type and the headers the sign option returns in AllowedHeaders.`,
              retryable: true,
            })
          : cause
      )
    );

    if (isRefused(reply, request.operation)) {
      const { error, gone } = refusalOf(reply, url, request);

      if (gone) {
        yield* Ref.set(opened, Option.none());
      }

      return yield* failure(error);
    }

    return { reply, url };
  });

  const upload = Effect.fnUntraced(function* uploadFile(
    prepared: PreparedFile<Meta>,
    input: Input,
    onLoaded: (loaded: number) => void
  ) {
    const { file, meta } = prepared;
    const context: Context = { file, input, meta };

    const held = yield* files.get(
      prepared,
      Effect.all({
        key: keyOf(context),
        opened: Ref.make(Option.none<Opened<Input>>()),
      })
    );

    const open = yield* Ref.get(held.opened);

    const contentType =
      file.type === "" ? "application/octet-stream" : file.type;

    if (Option.isNone(open) && !(yield* inParts(file))) {
      const { url } = yield* send(
        held,
        { contentType, key: held.key, operation: "putObject" },
        context,
        file,
        onLoaded
      );

      return { key: held.key, location: placeOf(url) };
    }

    const create: S3Request = {
      contentType,
      key: held.key,
      operation: "createMultipartUpload",
    };

    const started = Option.isSome(open)
      ? open.value
      : yield* send(held, create, context, "").pipe(
          Effect.flatMap(({ reply, url }) =>
            Effect.fromOption(tagOf("UploadId", reply.text)).pipe(
              Effect.mapError(() =>
                serverFailure(
                  `S3 answered createMultipartUpload of ${placeOf(url)} without an UploadId. Check that ${signs(create)}.`
                )
              )
            )
          ),
          Effect.map((uploadId) => ({ etags: [], input, uploadId })),
          Effect.tap((value) => Ref.set(held.opened, Option.some(value)))
        );

    const { uploadId } = started;
    const etags = [...started.etags];
    const parts = partsOf(file.size);

    onLoaded(parts[etags.length]?.start ?? file.size);

    for (const { end, start } of parts.slice(etags.length)) {
      const partNumber = etags.length + 1;

      const { reply, url } = yield* send(
        held,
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
      yield* Ref.set(
        held.opened,
        Option.some({ ...started, etags: [...etags] })
      );
      onLoaded(end);
    }

    const { url } = yield* send(
      held,
      { key: held.key, operation: "completeMultipartUpload", uploadId },
      context,
      completion(etags)
    );

    return { key: held.key, location: placeOf(url) };
  });

  const release = Effect.fnUntraced(function* release(
    prepared: PreparedFile<Meta>
  ) {
    const held = files.find(prepared);

    if (Option.isNone(held)) {
      return;
    }

    const open = yield* Ref.getAndSet(held.value.opened, Option.none());

    if (Option.isSome(open)) {
      const { input, uploadId } = open.value;

      yield* send(
        held.value,
        { key: held.value.key, operation: "abortMultipartUpload", uploadId },
        { file: prepared.file, input, meta: prepared.meta },
        ""
      ).pipe(Effect.ignore);
    }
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
