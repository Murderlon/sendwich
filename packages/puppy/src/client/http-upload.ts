import * as Array from "effect/Array";
import * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { FileRejection, Json } from "#protocol";
import { decodeJson, sizeBytes } from "#protocol";

import { messageOf, serverFailure, UploadFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import type { Plan, PreparedFile, Strategy } from "./strategy.js";
import type { Reply } from "./transport.js";
import { placeOf, resolveUrl, transportFor } from "./transport.js";
import type {
  HttpUploadContext,
  HttpUploadOptions,
  UploadError,
  UploadHandle,
} from "./types.js";

type Unverified = UploadFailure<"unverified">;

type Fields = Readonly<Record<string, string>>;

type Context<Meta, Input> = Omit<HttpUploadContext<Meta, Input>, "signal">;

const acceptPattern =
  /^(?:\*\/\*|[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)|\.[^\s/\\]+)$/u;

const normalized = (pattern: string) =>
  (pattern.startsWith(".") ? pattern : (pattern.split(";", 1)[0] ?? ""))
    .trim()
    .toLowerCase();

const acceptList = Schema.Array(Schema.String).check(
  Schema.makeFilter((list: readonly string[]) =>
    list.length === 0
      ? "accept lists no types. Leave accept out to take files of any type."
      : Array.findFirst(list, (pattern, index) =>
          acceptPattern.test(normalized(pattern))
            ? Option.none()
            : Option.some({
                issue: `"${pattern}" is not a MIME type, a type/* wildcard, "*/*" or a file extension such as ".heic".`,
                path: [index],
              })
        ).pipe(Option.getOrUndefined)
  )
);

const hook = Schema.declare(Predicate.isFunction, { expected: "a function" });

const atLeastOne = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    accept: Schema.optionalKey(acceptList),
    body: Schema.optionalKey(Schema.Literals(["multipart", "raw"])),
    credentials: Schema.optionalKey(
      Schema.Literals(["include", "omit", "same-origin"])
    ),
    errorMessage: Schema.optionalKey(hook),
    field: Schema.optionalKey(Schema.NonEmptyString),
    fields: Schema.optionalKey(hook),
    headers: Schema.optionalKey(
      Schema.Union([Schema.Record(Schema.String, Schema.String), hook])
    ),
    maxFiles: Schema.optionalKey(atLeastOne),
    maxSize: Schema.optionalKey(sizeBytes),
    method: Schema.optionalKey(Schema.Literals(["PATCH", "POST", "PUT"])),
    result: Schema.optionalKey(hook),
    timeout: Schema.optionalKey(atLeastOne),
    url: Schema.NonEmptyString,
  }).check(
    Schema.makeFilter(
      (options) =>
        options.body !== "raw" ||
        (options.field === undefined && options.fields === undefined) || {
          issue:
            "A raw body sends the file alone, so it has no form fields. Remove field and fields, or send a multipart body.",
          path: [options.field === undefined ? "fields" : "field"],
        }
    )
  )
);

const matches = (pattern: string, file: File) => {
  if (pattern === "*/*") {
    return true;
  }

  if (pattern.startsWith(".")) {
    return file.name.toLowerCase().endsWith(pattern);
  }

  const type = normalized(file.type);

  return pattern.endsWith("/*")
    ? type.startsWith(pattern.slice(0, -1))
    : type === pattern;
};

const failure = (error: UploadError<"unverified">): Unverified =>
  new UploadFailure({ error });

const textRecord = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.String)
);

const called = <A>(
  run: (signal: AbortSignal) => A | Promise<A>,
  problem: (detail: string) => Unverified
) =>
  Effect.tryPromise({
    catch: (cause) => problem(messageOf(cause)),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the option may answer with a value or a Promise
    try: (signal) => Promise.resolve(run(signal)),
  });

const recordFrom = <Meta, Input>(
  run: (context: HttpUploadContext<Meta, Input>) => Fields | Promise<Fields>,
  context: Context<Meta, Input>,
  problem: (detail: string) => Unverified
) =>
  called(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the option may answer with a value or a Promise
    (signal) => run({ ...context, signal }),
    problem
  ).pipe(
    Effect.flatMap((value) =>
      textRecord(value).pipe(
        Effect.mapError(() =>
          problem("it did not return an object of string values")
        )
      )
    )
  );

const fieldsProblem = (detail: string) =>
  serverFailure<"unverified">(
    `puppy/client could not build the form fields from the fields option of httpUpload: ${detail}. Return an object of field names to string values.`
  );

const headersProblem = (detail: string) =>
  serverFailure<"unverified">(
    `puppy/client could not build request headers from the headers option of httpUpload: ${detail}. Return an object of header names to string values.`
  );

const formOf = (field: string, fields: Fields, file: File) => {
  const form = new FormData();

  for (const [name, value] of Object.entries(fields)) {
    form.append(name, value);
  }

  form.append(field, file, file.name);

  return form;
};

const nullBody = new Set([204, 205, 304]);

const responseOf = ({ headers, status, text }: Reply) =>
  new Response(nullBody.has(status) ? null : text, { headers, status });

const decodeBody = decodeJson(Schema.Json);

const jsonOf = (text: string): Option.Option<Json> =>
  text === "" ? Option.none() : Result.getSuccess(decodeBody(text));

const named = (data: Json): Option.Option<string> => {
  if (
    Predicate.hasProperty(data, "message") &&
    Predicate.isString(data.message)
  ) {
    return Option.some(data.message);
  }

  return Predicate.hasProperty(data, "error") && Predicate.isString(data.error)
    ? Option.some(data.error)
    : Option.none();
};

const refusalOf = (
  status: number,
  data: Json,
  place: string
): UploadError<"unverified"> => {
  const said = (sentence: string) => `The upload endpoint ${place} ${sentence}`;

  switch (status) {
    case 400:
    case 422: {
      return {
        code: "bad_input",
        data,
        message: said(
          `refused the upload as bad input (status ${status}). Check the fields and the file the endpoint expects.`
        ),
        retryable: false,
      };
    }

    case 401:
    case 403: {
      return {
        code: "forbidden",
        data,
        message: said(
          `refused the upload (status ${status}). Check that the headers option sends the credentials the endpoint expects.`
        ),
        retryable: false,
      };
    }

    case 408: {
      return {
        code: "timeout",
        message: said(
          "timed out waiting for the upload (status 408). Try again."
        ),
        retryable: true,
      };
    }

    case 413: {
      return {
        code: "too_large",
        message: said(
          "refused the file as too large (status 413). Send a smaller file, or raise the endpoint's body size limit."
        ),
        retryable: false,
      };
    }

    case 415: {
      return {
        code: "invalid_type",
        message: said(
          "refused the file type (status 415). Send a type the endpoint accepts."
        ),
        retryable: false,
      };
    }

    default: {
      const retryable = status === 429 || status >= 500;

      return {
        code: "server",
        message: said(
          retryable
            ? `answered ${status}. Try again later.`
            : `answered ${status}. Check that the url, method and body options match what the endpoint expects.`
        ),
        retryable,
      };
    }
  }
};

const randomness = Crypto.make({
  digest: () =>
    Effect.die(new Error("puppy/client uses its Crypto only for random keys")),
  randomBytes: (size) =>
    globalThis.crypto.getRandomValues(new Uint8Array(size)),
});

export const httpUpload = <
  Result = unknown,
  Meta = Readonly<Record<string, never>>,
  Input = undefined,
>(
  options: HttpUploadOptions<Result, Meta, Input>
): UploadHandle<Result, Meta, Input, "unverified"> => {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `puppy httpUpload options are not valid: ${issue.message}`
        )
    )
  );

  const raw = parsed.body === "raw";
  const maxSize = parsed.maxSize ?? Number.POSITIVE_INFINITY;
  const patterns = parsed.accept?.map(normalized);
  const transport = transportFor();
  const keys = new WeakMap<File, Map<string, string>>();

  const policy = {
    check: (file: File) => {
      if (
        patterns !== undefined &&
        !patterns.some((pattern) => matches(pattern, file))
      ) {
        return Result.fail<FileRejection>({ reason: "type" });
      }

      return file.size > maxSize
        ? Result.fail<FileRejection>({ maxSize, reason: "size" })
        : Result.void;
    },
    config: {
      accept: (patterns ?? []).map((pattern) => ({ maxSize, pattern })),
      inputRequired: false,
      maxFiles: parsed.maxFiles ?? Number.POSITIVE_INFINITY,
    },
  };

  const { errorMessage, result } = options;

  const read = (reply: Reply, url: URL): Effect.Effect<Result, Unverified> =>
    result === undefined
      ? Effect.succeed(
          // SAFETY: HttpUploadOptions requires result whenever Result is not unknown, so without result any body value is a Result.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Result exists only in the caller's type arguments, so no runtime value can show it is unknown
          Option.getOrElse(jsonOf(reply.text), () =>
            reply.text === "" ? null : reply.text
          ) as Result
        )
      : called(
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and result may answer with a value or a Promise
          () => result(responseOf(reply)),
          (detail) =>
            serverFailure<"unverified">(
              `The upload endpoint ${placeOf(url)} answered ${reply.status}, and the result option of httpUpload threw: ${detail}. Make result return the value for this response.`
            )
        );

  const refused = (reply: Reply, url: URL) =>
    Effect.gen(function* refuse() {
      const data = jsonOf(reply.text);

      const error = refusalOf(
        reply.status,
        Option.getOrNull(data),
        placeOf(url)
      );

      const custom =
        errorMessage === undefined
          ? Option.none<string | undefined>()
          : yield* Effect.tryPromise(
              // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and errorMessage may answer with a value or a Promise
              () => Promise.resolve(errorMessage(responseOf(reply)))
            ).pipe(Effect.option);

      const message = custom.pipe(
        Option.filter(
          (text): text is string => Predicate.isString(text) && text !== ""
        ),
        Option.orElse(() => data.pipe(Option.flatMap(named))),
        Option.getOrElse(() => error.message)
      );

      return yield* failure({ ...error, message });
    });

  const headersFor = (context: Context<Meta, Input>) =>
    (Predicate.isFunction(options.headers)
      ? recordFrom(options.headers, context, headersProblem)
      : Effect.succeed(options.headers ?? {})
    ).pipe(
      Effect.flatMap((custom) =>
        Effect.try({
          catch: () =>
            headersProblem(
              "a header name or value is not valid in an HTTP request"
            ),
          try: (): Fields => {
            const headers = new Headers();

            if (raw && context.file.type !== "") {
              headers.set("content-type", context.file.type);
            }

            for (const [name, value] of Object.entries(custom)) {
              headers.set(name, value);
            }

            return Object.fromEntries(headers);
          },
        })
      )
    );

  const keyOf = ({ file, id }: PreparedFile<Meta>) =>
    Effect.suspend(() => {
      const known = keys.get(file) ?? new Map<string, string>();

      keys.set(file, known);

      return Option.match(Option.fromUndefinedOr(known.get(id)), {
        onNone: () =>
          randomness.randomUUIDv4.pipe(
            Effect.orDie,
            Effect.tap((key) => Effect.sync(() => known.set(id, key)))
          ),
        onSome: Effect.succeed,
      });
    });

  const planOf = (prepared: PreparedFile<Meta>, input: Input, url: URL) =>
    Effect.gen(function* planFile() {
      const { file, meta } = prepared;

      const context: Context<Meta, Input> = {
        file,
        idempotencyKey: yield* keyOf(prepared),
        input,
        meta,
      };

      const body = raw
        ? file
        : formOf(
            parsed.field ?? "file",
            options.fields === undefined
              ? {}
              : yield* recordFrom(options.fields, context, fieldsProblem),
            file
          );

      const plan: Plan<Result, "unverified"> = {
        run: (onLoaded) =>
          Effect.gen(function* send() {
            const reply = yield* transport
              .upload({
                body,
                credentials: parsed.credentials ?? "same-origin",
                headers: yield* headersFor(context),
                method: parsed.method ?? "POST",
                onLoaded: (loaded) => {
                  onLoaded(Math.min(loaded, file.size));
                },
                stall: Option.fromUndefinedOr(parsed.timeout),
                stream: false,
                url,
              })
              .pipe(
                Effect.mapError(({ error }) =>
                  error.code === "network"
                    ? failure({
                        code: "network",
                        message: `The upload endpoint ${placeOf(url)} could not be reached. Check the connection, and that the endpoint allows this origin and the headers the headers option sends in its CORS headers.`,
                        retryable: true,
                      })
                    : failure(error)
                )
              );

            if (reply.status < 200 || reply.status > 299) {
              return yield* refused(reply, url);
            }

            return {
              key: null,
              ref: null,
              result: yield* read(reply, url),
              url: null,
            };
          }),
      };

      return [prepared.id, plan] as const;
    });

  const strategy: Strategy<Result, Meta, Input, "unverified"> = {
    known: Option.some(policy),
    loadPolicy: Effect.succeed(policy),
    prepare: ({ files, input }) =>
      resolveUrl(options.url, () =>
        serverFailure<"unverified">(
          `puppy/client cannot resolve the url "${options.url}" of httpUpload. Outside the browser, pass an absolute url such as "https://api.example.com/photos".`
        )
      ).pipe(
        Effect.flatMap((url) =>
          Effect.all(files.map((prepared) => planOf(prepared, input, url)))
        ),
        Effect.map((plans) => new Map(plans))
      ),
  };

  const { upload, uploader } = looseHandle({
    attempts: 1,
    ids: Ref.makeUnsafe(0),
    messages: { ...defaultMessages, ...options.messages },
    strategy: () => strategy,
  });

  return { config: policy.config, upload, uploader };
};
