import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { AcceptRule, FileRejection, Json, RouteConfig } from "#protocol";
import { decodeJson, sizeBytes } from "#protocol";

import { messageOf, UploadFailure } from "./failure.js";
import type {
  Completion,
  Plan,
  Policy,
  PreparedFile,
  Strategy,
} from "./strategy.js";
import type {
  Credentials,
  Reply,
  TransportPort,
  UploadMethod,
} from "./transport.js";
import type {
  HttpUploadContext,
  HttpUploadOptions,
  UploadError,
} from "./types.js";

type Unverified = UploadFailure<"unverified">;

type Fields = Readonly<Record<string, string>>;

type MaybePromise<A> = A | Promise<A>;

type Hook<Meta, Input> = (
  context: HttpUploadContext<Meta, Input>
) => MaybePromise<Fields>;

type Context<Meta, Input> = Omit<HttpUploadContext<Meta, Input>, "signal">;

export interface HttpSettings<Result, Meta, Input> {
  readonly url: string;
  readonly method: UploadMethod;
  readonly body: "multipart" | "raw";
  readonly field: string;
  readonly fields: Option.Option<Hook<Meta, Input>>;
  readonly headers: Option.Option<Fields | Hook<Meta, Input>>;
  readonly idempotencyKey: Option.Option<string>;
  readonly credentials: Credentials;
  readonly stall: Option.Option<number>;
  readonly result: Option.Option<(response: Response) => MaybePromise<Result>>;
  readonly errorMessage: Option.Option<
    (response: Response) => MaybePromise<string | undefined>
  >;
  readonly policy: Policy;
}

export type Read<Done> = (
  reply: Reply,
  url: URL
) => Effect.Effect<Done, Unverified>;

const hook = Schema.declare(Predicate.isFunction, { expected: "a function" });

const headerName = Schema.String.check(
  Schema.isPattern(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u, {
    expected: 'an HTTP header name, such as "Idempotency-Key"',
  })
);

const acceptPattern =
  /^(?:\*\/\*|[a-z0-9!#$&^_.+-]+\/(?:\*|[a-z0-9!#$&^_.+-]+)|\.[^\s/\\]+)$/u;

const normalizePattern = (pattern: string) =>
  pattern.startsWith(".")
    ? pattern.trim().toLowerCase()
    : (pattern.split(";", 1)[0] ?? "").trim().toLowerCase();

const acceptList = Schema.Array(Schema.String).check(
  Schema.makeFilter((list: readonly string[]) => {
    if (list.length === 0) {
      return "accept lists no types. Leave accept out to take files of any type.";
    }

    return Array.findFirst(list, (pattern, index) =>
      acceptPattern.test(normalizePattern(pattern))
        ? Option.none()
        : Option.some({
            issue: `"${pattern}" is not a MIME type, a type/* wildcard, "*/*" or a file extension such as ".heic".`,
            path: [index],
          })
    ).pipe(Option.getOrUndefined);
  })
);

const fileCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const millis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const httpOptions = Schema.Struct({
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
  idempotencyKey: Schema.optionalKey(headerName),
  maxFiles: Schema.optionalKey(fileCount),
  maxSize: Schema.optionalKey(sizeBytes),
  method: Schema.optionalKey(Schema.Literals(["PATCH", "POST", "PUT"])),
  result: Schema.optionalKey(hook),
  timeout: Schema.optionalKey(millis),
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
);

const decodeOptions = Schema.decodeUnknownResult(httpOptions);

const optionsProblem = (message: string) =>
  new TypeError(`puppy httpUpload options are not valid: ${message}`);

const typeOf = (file: File) =>
  (file.type.split(";", 1)[0] ?? "").trim().toLowerCase();

const matches = (pattern: string, file: File) => {
  if (pattern === "*/*") {
    return true;
  }

  if (pattern.startsWith(".")) {
    return file.name.toLowerCase().endsWith(pattern);
  }

  return pattern.endsWith("/*")
    ? typeOf(file).startsWith(pattern.slice(0, -1))
    : typeOf(file) === pattern;
};

const policyOf = (
  accept: Option.Option<readonly string[]>,
  maxSize: number,
  maxFiles: number
): Policy => {
  const patterns = accept.pipe(
    Option.map((list) => list.map((pattern) => normalizePattern(pattern)))
  );

  const config: RouteConfig = {
    accept: Option.getOrElse(patterns, () => []).map((pattern): AcceptRule => ({
      maxSize,
      pattern,
    })),
    inputRequired: false,
    maxFiles,
  };

  return {
    check: (file) => {
      if (
        Option.isSome(patterns) &&
        !patterns.value.some((pattern) => matches(pattern, file))
      ) {
        return Result.fail<FileRejection>({ reason: "type" });
      }

      return file.size > maxSize
        ? Result.fail<FileRejection>({ maxSize, reason: "size" })
        : Result.void;
    },
    config,
  };
};

export const parseHttpOptions = <Result, Meta, Input>(
  options: HttpUploadOptions<Result, Meta, Input>
): HttpSettings<Result, Meta, Input> => {
  const decoded = decodeOptions(options);

  if (Result.isFailure(decoded)) {
    throw optionsProblem(decoded.failure.message);
  }

  const parsed = decoded.success;

  return {
    body: parsed.body ?? "multipart",
    credentials: parsed.credentials ?? "same-origin",
    errorMessage: Option.fromUndefinedOr(options.errorMessage),
    field: parsed.field ?? "file",
    fields: Option.fromUndefinedOr(options.fields),
    headers: Option.fromUndefinedOr(options.headers),
    idempotencyKey: Option.fromUndefinedOr(parsed.idempotencyKey),
    method: parsed.method ?? "POST",
    policy: policyOf(
      Option.fromUndefinedOr(parsed.accept),
      parsed.maxSize ?? Number.POSITIVE_INFINITY,
      parsed.maxFiles ?? Number.POSITIVE_INFINITY
    ),
    result: Option.fromUndefinedOr(options.result),
    stall: Option.fromUndefinedOr(parsed.timeout),
    url: parsed.url,
  };
};

const failure = (error: UploadError<"unverified">) =>
  new UploadFailure<"unverified">({ error });

const serverFailure = (message: string) =>
  failure({ code: "server", message, retryable: false });

const textRecord = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.String)
);

const called = <Meta, Input>(
  run: Hook<Meta, Input>,
  context: Context<Meta, Input>,
  problem: (detail: string) => Unverified
) =>
  Effect.tryPromise({
    catch: (cause) => problem(messageOf(cause)),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the hook may answer with a value or a Promise
    try: (signal) => Promise.resolve(run({ ...context, signal })),
  }).pipe(
    Effect.flatMap((value) =>
      textRecord(value).pipe(
        Effect.mapError(() =>
          problem("it did not return an object of string values")
        )
      )
    )
  );

const fieldsProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build the form fields from the fields option of httpUpload: ${detail}. Return an object of field names to string values.`
  );

const headersProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build request headers from the headers option of httpUpload: ${detail}. Return an object of header names to string values.`
  );

const resolved = (url: string) =>
  Effect.try({
    catch: () =>
      serverFailure(
        `puppy/client cannot resolve the url "${url}" of httpUpload. Outside the browser, pass an absolute url such as "https://api.example.com/photos".`
      ),
    try: () => {
      const host: unknown = globalThis;

      return new URL(
        url,
        Predicate.hasProperty(host, "location") &&
          Predicate.hasProperty(host.location, "href") &&
          Predicate.isString(host.location.href)
          ? host.location.href
          : undefined
      );
    },
  });

const placeOf = (url: URL) => `${url.origin}${url.pathname}`;

const nullBody = new Set([204, 205, 304]);

const responseOf = (reply: Reply, url: URL) =>
  Effect.try({
    catch: () =>
      serverFailure(
        `The upload endpoint ${placeOf(url)} answered with status ${reply.status}, which puppy cannot read as an HTTP response.`
      ),
    try: () =>
      new Response(nullBody.has(reply.status) ? null : reply.text, {
        headers: reply.headers,
        status: reply.status,
      }),
  });

const decodeBody = decodeJson(Schema.Json);

const jsonOf = (text: string): Option.Option<Json> =>
  text === "" ? Option.none() : Result.getSuccess(decodeBody(text));

export const readBody: Read<Json> = (reply) =>
  Effect.succeed(
    reply.text === ""
      ? null
      : Option.getOrElse(jsonOf(reply.text), () => reply.text)
  );

export const readWith =
  <Done>(result: (response: Response) => MaybePromise<Done>): Read<Done> =>
  (reply, url) =>
    responseOf(reply, url).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({
          catch: (cause) =>
            serverFailure(
              `The upload endpoint ${placeOf(url)} answered ${reply.status}, and the result option of httpUpload threw: ${messageOf(cause)}. Make result return the value for this response.`
            ),
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and result may answer with a value or a Promise
          try: () => Promise.resolve(result(response)),
        })
      )
    );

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

type Refusal =
  | { readonly code: "bad_input" | "forbidden"; readonly sentence: string }
  | {
      readonly code: "invalid_type" | "server" | "timeout" | "too_large";
      readonly retryable: boolean;
      readonly sentence: string;
    };

const refusalOf = (status: number): Refusal => {
  switch (status) {
    case 400:
    case 422: {
      return {
        code: "bad_input",
        sentence: `refused the upload as bad input (status ${status}). Check the fields and the file the endpoint expects.`,
      };
    }

    case 401:
    case 403: {
      return {
        code: "forbidden",
        sentence: `refused the upload (status ${status}). Check that the headers option sends the credentials the endpoint expects.`,
      };
    }

    case 408: {
      return {
        code: "timeout",
        retryable: true,
        sentence: "timed out waiting for the upload (status 408). Try again.",
      };
    }

    case 413: {
      return {
        code: "too_large",
        retryable: false,
        sentence:
          "refused the file as too large (status 413). Send a smaller file, or raise the endpoint's body size limit.",
      };
    }

    case 415: {
      return {
        code: "invalid_type",
        retryable: false,
        sentence:
          "refused the file type (status 415). Send a type the endpoint accepts.",
      };
    }

    default: {
      const retryable = status === 429 || status >= 500;

      return {
        code: "server",
        retryable,
        sentence: retryable
          ? `answered ${status}. Try again later.`
          : `answered ${status}. Check that the url, method and body options match what the endpoint expects.`,
      };
    }
  }
};

const customMessage = <Result, Meta, Input>(
  settings: HttpSettings<Result, Meta, Input>,
  reply: Reply,
  url: URL
) =>
  Option.match(settings.errorMessage, {
    onNone: () => Effect.succeed(Option.none<string>()),
    onSome: (errorMessage) =>
      responseOf(reply, url).pipe(
        Effect.flatMap((response) =>
          Effect.tryPromise(
            // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and errorMessage may answer with a value or a Promise
            () => Promise.resolve(errorMessage(response))
          )
        ),
        Effect.map((message) =>
          Predicate.isString(message) && message !== ""
            ? Option.some(message)
            : Option.none()
        ),
        Effect.orElseSucceed(() => Option.none<string>())
      ),
  });

const refused = <Result, Meta, Input>(
  settings: HttpSettings<Result, Meta, Input>,
  reply: Reply,
  url: URL
) =>
  Effect.gen(function* refuse() {
    const refusal = refusalOf(reply.status);
    const data = jsonOf(reply.text);

    const message = (yield* customMessage(settings, reply, url)).pipe(
      Option.orElse(() => data.pipe(Option.flatMap(named))),
      Option.getOrElse(
        () => `The upload endpoint ${placeOf(url)} ${refusal.sentence}`
      )
    );

    if (refusal.code === "bad_input" || refusal.code === "forbidden") {
      return yield* failure({
        code: refusal.code,
        data: Option.getOrNull(data),
        message,
        retryable: false,
      });
    }

    if (refusal.code === "server") {
      return yield* failure({
        code: "server",
        message,
        retryable: refusal.retryable,
      });
    }

    if (refusal.code === "timeout") {
      return yield* failure({ code: "timeout", message, retryable: true });
    }

    return yield* failure({ code: refusal.code, message, retryable: false });
  });

const unreachable = (idempotencyKey: Option.Option<string>, url: URL) =>
  failure({
    code: "network",
    message: `The upload endpoint ${placeOf(url)} could not be reached. Check the connection, and that the endpoint allows this origin${Option.match(
      idempotencyKey,
      { onNone: () => "", onSome: (name) => ` and the ${name} header` }
    )} in its CORS headers.`,
    retryable: true,
  });

const formOf = (field: string, fields: Fields, file: File) => {
  const form = new FormData();

  for (const [name, value] of Object.entries(fields)) {
    form.append(name, value);
  }

  form.append(field, file, file.name);

  return form;
};

const headersFor = <Result, Meta, Input>(
  settings: HttpSettings<Result, Meta, Input>,
  context: Context<Meta, Input>,
  key: Option.Option<string>
) =>
  Option.match(settings.headers, {
    onNone: () => Effect.succeed<Fields>({}),
    onSome: (option) =>
      Predicate.isFunction(option)
        ? called(option, context, headersProblem)
        : Effect.succeed(option),
  }).pipe(
    Effect.flatMap((custom) =>
      Effect.try({
        catch: () =>
          headersProblem(
            "a header name or value is not valid in an HTTP request"
          ),
        try: (): Fields => {
          const headers = new Headers();

          if (settings.body === "raw" && context.file.type !== "") {
            headers.set("content-type", context.file.type);
          }

          for (const [name, value] of Object.entries(custom)) {
            headers.set(name, value);
          }

          if (Option.isSome(settings.idempotencyKey) && Option.isSome(key)) {
            headers.set(settings.idempotencyKey.value, key.value);
          }

          return Object.fromEntries(headers);
        },
      })
    )
  );

const idempotencyKeyOf = (
  keys: WeakMap<File, Map<string, string>>,
  { file, id }: Pick<PreparedFile<unknown>, "file" | "id">
) =>
  Effect.try({
    catch: () =>
      serverFailure(
        "puppy/client needs crypto.randomUUID for the idempotencyKey option of httpUpload, and this page has none. Browsers expose it only on https pages and localhost."
      ),
    try: () => {
      const known = keys.get(file) ?? new Map<string, string>();
      // @effect-diagnostics-next-line cryptoRandomUUIDInEffect:off -- the store runs with no services, so the Crypto service has no provider, and the backend needs only a random v4 UUID
      const key = known.get(id) ?? crypto.randomUUID();

      keys.set(file, known.set(id, key));

      return key;
    },
  });

export const httpStrategy = <Done, Result, Meta, Input>(
  settings: HttpSettings<Result, Meta, Input>,
  read: Read<Done>,
  transport: TransportPort
): Strategy<Done, Meta, Input, "unverified"> => {
  const keys = new WeakMap<File, Map<string, string>>();

  const planOf = (
    prepared: PreparedFile<Meta>,
    input: Input,
    url: URL
  ): Effect.Effect<Plan<Done, "unverified">, Unverified> =>
    Effect.gen(function* planFile() {
      const { file, meta } = prepared;
      const context: Context<Meta, Input> = { file, input, meta };

      const fields =
        settings.body === "raw"
          ? {}
          : yield* Option.match(settings.fields, {
              onNone: () => Effect.succeed<Fields>({}),
              onSome: (run) => called(run, context, fieldsProblem),
            });

      const key = Option.isSome(settings.idempotencyKey)
        ? Option.some(yield* idempotencyKeyOf(keys, prepared))
        : Option.none<string>();

      return {
        run: (onLoaded) =>
          Effect.gen(function* send() {
            const headers = yield* headersFor(settings, context, key);

            const reply = yield* transport
              .upload({
                body:
                  settings.body === "raw"
                    ? file
                    : formOf(settings.field, fields, file),
                credentials: settings.credentials,
                headers,
                method: settings.method,
                onLoaded: (loaded) => {
                  onLoaded(Math.min(loaded, file.size));
                },
                stall: settings.stall,
                stream: false,
                url,
              })
              .pipe(
                Effect.mapError(({ error }) =>
                  error.code === "network"
                    ? unreachable(settings.idempotencyKey, url)
                    : failure(error)
                )
              );

            if (reply.status < 200 || reply.status > 299) {
              return yield* refused(settings, reply, url);
            }

            const done: Completion<Done, "unverified"> = {
              key: null,
              ref: null,
              result: yield* read(reply, url),
              url: null,
            };

            return done;
          }),
      };
    });

  return {
    known: Option.some(settings.policy),
    loadPolicy: Effect.succeed(settings.policy),
    prepare: ({ files, input }) =>
      resolved(settings.url).pipe(
        Effect.flatMap((url) =>
          Effect.all(
            files.map((prepared) =>
              planOf(prepared, input, url).pipe(
                Effect.map((plan) => [prepared.id, plan] as const)
              )
            )
          )
        ),
        Effect.map((plans) => new Map(plans))
      ),
  };
};
