import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { restrictionsOf } from "#protocol";

import type { ErrorFacts, UploadFailure } from "./failure.js";
import { failure, messageOf, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import {
  called,
  headerRecord,
  hook,
  perFile,
  randomKey,
  requestFields,
  restrictionFields,
  stringRecord,
} from "./shared.js";
import type { Plan, PreparedFile, Strategy } from "./strategy.js";
import type { Reply } from "./transport.js";
import { placeOf, resolveUrl, transportFor } from "./transport.js";
import type {
  HttpUploadContext,
  HttpUploadOptions,
  NoMeta,
  UploadHandle,
} from "./types.js";

type Fields = Readonly<Record<string, string>>;

type Context<Meta, Input> = Omit<HttpUploadContext<Meta, Input>, "signal">;

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    ...restrictionFields,
    body: Schema.optionalKey(Schema.Literals(["multipart", "raw"])),
    ...requestFields,
    errorMessage: Schema.optionalKey(hook),
    field: Schema.optionalKey(Schema.NonEmptyString),
    fields: Schema.optionalKey(hook),
    method: Schema.optionalKey(Schema.Literals(["PATCH", "POST", "PUT"])),
    url: Schema.Union([Schema.NonEmptyString, hook]),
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

const recordFrom = <Meta, Input>(
  run: (context: HttpUploadContext<Meta, Input>) => Fields | Promise<Fields>,
  context: Context<Meta, Input>,
  problem: (detail: string) => UploadFailure
) => called((signal) => run({ ...context, signal }), problem, stringRecord);

const fieldsProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build the form fields from the fields option of httpUpload: ${detail}. Return an object of field names to string values.`
  );

const urlProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not get the upload url from the url option of httpUpload: ${detail}. Return the url to send the file to, such as "/api/photos/" plus the file's name.`
  );

const unresolved = (url: string) => () =>
  serverFailure(
    `puppy/client cannot resolve the url "${url}" of httpUpload. Outside the browser, pass an absolute url such as "https://api.example.com/photos".`
  );

const headersProblem = (detail: string) =>
  serverFailure(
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

const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

const jsonOf = (text: string): Option.Option<Schema.Json> =>
  text === "" ? Option.none() : decodeBody(text);

const named = (data: Schema.Json): Option.Option<string> => {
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

interface Wording {
  readonly appWorded: boolean;
  readonly threw: Option.Option<string>;
}

const refusalOf = (
  status: number,
  data: Schema.Json,
  place: string,
  { appWorded, threw }: Wording
): ErrorFacts => {
  const said = (sentence: string) =>
    [
      `The upload endpoint ${place} ${sentence}`,
      ...Option.toArray(
        threw.pipe(
          Option.map(
            (reason) =>
              `The errorMessage option threw: ${reason}, so puppy showed its own message. Fix errorMessage, or return undefined to keep puppy's message.`
          )
        )
      ),
      ...Option.toArray(
        named(data).pipe(Option.map((text) => `It said: ${text}`))
      ),
    ].join(" ");

  switch (status) {
    case 400:
    case 422: {
      return {
        code: "bad_input",
        data,
        detail: said(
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
        detail: said(
          appWorded
            ? `refused the upload (status ${status}).`
            : `refused the upload (status ${status}). Check that the headers option sends the credentials the endpoint expects.`
        ),
        retryable: false,
      };
    }

    case 408: {
      return {
        code: "timeout",
        detail: said(
          "timed out waiting for the upload (status 408). Try again."
        ),
        retryable: true,
      };
    }

    case 413: {
      return {
        code: "too_large",
        detail: said(
          "refused the file as too large (status 413). Send a smaller file, or raise the endpoint's body size limit."
        ),
        retryable: false,
      };
    }

    case 415: {
      return {
        code: "invalid_type",
        detail: said(
          "refused the file type (status 415). Send a type the endpoint accepts."
        ),
        retryable: false,
      };
    }

    default: {
      const retryable = status === 429 || status >= 500;

      return {
        code: "server",
        detail: said(
          retryable
            ? `answered ${status}. Try again later.`
            : `answered ${status}. Check that the url, method and body options match what the endpoint expects.`
        ),
        retryable,
      };
    }
  }
};

export const httpUpload = <Result = unknown, Meta = NoMeta, Input = undefined>(
  options: HttpUploadOptions<Meta, Input>
): UploadHandle<Result, Meta, Input> => {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `puppy httpUpload options are not valid: ${issue.message}`
        )
    )
  );

  const raw = parsed.body === "raw";
  const transport = transportFor();
  const keys = perFile<string>();

  const { errorMessage = constUndefined } = options;

  const read = (reply: Reply): Result =>
    // SAFETY: Result is what the caller states its own backend answers, and puppy cannot check that, so the parsed body stands as a Result.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Result exists only in the caller's type arguments, so no runtime value can show it is unknown
    Option.getOrElse(jsonOf(reply.text), () =>
      reply.text === "" ? null : reply.text
    ) as Result;

  const refused = (reply: Reply, url: URL) =>
    Effect.gen(function* refuse() {
      const custom = yield* Effect.tryPromise(() =>
        Promise.resolve(errorMessage(responseOf(reply)))
      ).pipe(Effect.result);

      const message = Result.getOrUndefined(custom);
      const appWorded = Predicate.isString(message) && message !== "";

      const facts = refusalOf(
        reply.status,
        Option.getOrNull(jsonOf(reply.text)),
        placeOf(url),
        {
          appWorded,
          threw: Result.match(custom, {
            onFailure: ({ cause }) => Option.some(messageOf(cause)),
            onSuccess: () => Option.none(),
          }),
        }
      );

      return yield* failure(facts, appWorded ? message : undefined);
    });

  const headersFor = (context: Context<Meta, Input>) =>
    (Predicate.isFunction(options.headers)
      ? recordFrom(options.headers, context, headersProblem)
      : Effect.succeed(options.headers ?? {})
    ).pipe(
      Effect.flatMap((custom) =>
        headerRecord(
          headersProblem,
          raw && context.file.type !== ""
            ? { "content-type": context.file.type }
            : {},
          custom
        )
      )
    );

  const { url: urlOption } = options;

  const urlFor = (context: Context<Meta, Input>) =>
    (Predicate.isFunction(urlOption)
      ? called((signal) => urlOption({ ...context, signal }), urlProblem, [
          Schema.NonEmptyString,
          "it did not return a non-empty string",
        ])
      : Effect.succeed(urlOption)
    ).pipe(Effect.flatMap((url) => resolveUrl(url, unresolved(url))));

  const planOf = (prepared: PreparedFile<Meta>, input: Input) =>
    Effect.gen(function* planFile() {
      const { file, meta, relativePath } = prepared;

      const context: Context<Meta, Input> = {
        file,
        idempotencyKey: yield* keys.get(prepared, randomKey),
        input,
        meta,
        relativePath,
      };

      const plan: Plan<Result> = {
        run: (onLoaded) =>
          Effect.gen(function* send() {
            const url = yield* urlFor(context);

            const body = raw
              ? file
              : formOf(
                  parsed.field ?? "file",
                  options.fields === undefined
                    ? {}
                    : yield* recordFrom(options.fields, context, fieldsProblem),
                  file
                );

            const reply = yield* transport({
              body,
              credentials: parsed.credentials ?? "same-origin",
              headers: yield* headersFor(context),
              method: parsed.method ?? "POST",
              onLoaded: (loaded) => {
                onLoaded(Math.min(loaded, file.size));
              },
              stall: Option.fromUndefinedOr(parsed.timeout),
              url,
            }).pipe(
              Effect.mapError((cause) =>
                cause.error.code === "network"
                  ? failure({
                      code: "network",
                      detail: `The upload endpoint ${placeOf(url)} could not be reached. Check the connection, and that the endpoint allows this origin and the headers the headers option sends in its CORS headers.`,
                      retryable: true,
                    })
                  : cause
              )
            );

            if (reply.status < 200 || reply.status > 299) {
              return yield* refused(reply, url);
            }

            return read(reply);
          }),
      };

      return [prepared.id, plan] as const;
    });

  const strategy: Strategy<Result, Meta, Input> = {
    prepare: ({ files, input }) =>
      Effect.all(files.map((prepared) => planOf(prepared, input))).pipe(
        Effect.map((plans) => new Map(plans))
      ),
    restrictions: restrictionsOf(parsed),
  };

  return looseHandle({
    attempts: 1,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
};
