import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
import type { Reply } from "./transport.js";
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

type Refusal = "busy" | "forbidden" | "refused" | "timeout" | "too_large";

const refusalByCode = new Map<string, Refusal>([
  ["AccessDenied", "forbidden"],
  ["EntityTooLarge", "too_large"],
  ["ExpiredToken", "forbidden"],
  ["InternalError", "busy"],
  ["InvalidAccessKeyId", "forbidden"],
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

const xmlEntities = new Map([
  ["&amp;", "&"],
  ["&apos;", "'"],
  ["&gt;", ">"],
  ["&lt;", "<"],
  ["&quot;", '"'],
]);

const tagOf = (tag: RegExp, xml: string) =>
  Option.fromNullishOr(tag.exec(xml)?.groups?.text).pipe(
    Option.map((text) =>
      text.replaceAll(
        /&(?:amp|apos|gt|lt|quot);/gu,
        (entity) => xmlEntities.get(entity) ?? entity
      )
    )
  );

const errorDocument = /^\s*(?:<\?xml[^>]*\?>\s*)?<Error>/u;

type Said = (hint: string) => string;

const errorOf = {
  busy: (said: Said): UploadError => ({
    code: "server",
    message: said("Try again later."),
    retryable: true,
  }),
  forbidden: (said: Said, text: string): UploadError => ({
    code: "forbidden",
    data: text,
    message: said(
      "Check that the sign option signs a PUT of this key, with the headers it returns, using current credentials that may write to the bucket."
    ),
    retryable: false,
  }),
  refused: (said: Said): UploadError => ({
    code: "server",
    message: said(
      "Check that the sign option signs a PUT to an existing bucket."
    ),
    retryable: false,
  }),
  timeout: (said: Said): UploadError => ({
    code: "timeout",
    message: said("Try again."),
    retryable: true,
  }),
  too_large: (said: Said): UploadError => ({
    code: "too_large",
    message: said("Send a smaller file. One PUT to S3 takes at most 5 GB."),
    retryable: false,
  }),
} satisfies Record<Refusal, (said: Said, text: string) => UploadError>;

const refusalOf = ({ status, text }: Reply, url: URL): UploadError => {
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

  return errorOf[refusal](said, text);
};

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

const signProblem = (key: string) => (detail: string) =>
  serverFailure(
    `puppy/client could not sign the upload of "${key}" with the sign option of s3Upload: ${detail}. Return { url, headers } with the presigned PUT URL and the headers it was signed with.`
  );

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
  const keys = perFile<string>();

  const { key, sign } = options;

  type Context = Omit<S3UploadContext<Meta, Input>, "signal">;

  const keyOf = (prepared: PreparedFile<Meta>, context: Context) => {
    const problem = keyProblem(context.file.name);

    return keys(
      prepared,
      key === undefined
        ? randomKey.pipe(Effect.map((uuid) => `${uuid}/${context.file.name}`))
        : called(() => key(context), problem).pipe(
            Effect.flatMap((value) =>
              decodeKey(value).pipe(
                Effect.mapError(() =>
                  problem("it did not return a non-empty string")
                )
              )
            )
          )
    );
  };

  const signed = (
    request: Extract<S3Request, { readonly operation: "putObject" }>,
    context: Context
  ) => {
    const problem = signProblem(request.key);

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
            const all = new Headers({ "content-type": request.contentType });

            for (const [name, value] of Object.entries(headers ?? {})) {
              all.set(name, value);
            }

            return { headers: Object.fromEntries(all), url };
          },
        })
      )
    );
  };

  const upload = Effect.fnUntraced(function* uploadFile(
    prepared: PreparedFile<Meta>,
    input: Input,
    onLoaded: (loaded: number) => void
  ) {
    const { file, meta } = prepared;
    const context: Context = { file, input, meta };

    const request: S3Request = {
      contentType: file.type === "" ? "application/octet-stream" : file.type,
      key: yield* keyOf(prepared, context),
      operation: "putObject",
    };

    const { headers, url } = yield* signed(request, context);

    const reply = yield* transport({
      body: file,
      credentials: "omit",
      headers,
      method: "PUT",
      onLoaded,
      stall: Option.fromUndefinedOr(parsed.timeout),
      url,
    }).pipe(
      Effect.mapError((cause) =>
        cause.error.code === "network" ? unreachable(url) : cause
      )
    );

    if (
      reply.status < 200 ||
      reply.status > 299 ||
      errorDocument.test(reply.text)
    ) {
      return yield* failure(refusalOf(reply, url));
    }

    return { key: request.key, location: placeOf(url) };
  });

  const strategy: Strategy<S3Object, Meta, Input> = {
    prepare: ({ files, input }) =>
      Effect.succeed(
        new Map(
          files.map((prepared) => [
            prepared.id,
            { run: (onLoaded) => upload(prepared, input, onLoaded) },
          ])
        )
      ),
    restrictions: restrictionsOf(parsed),
  };

  return looseHandle({
    attempts: 3,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
};
