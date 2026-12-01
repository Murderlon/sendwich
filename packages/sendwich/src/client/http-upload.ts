import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import { restrictionsOf } from "#protocol";
import type { Json } from "#protocol/types";

import {
  credentialsCheck,
  hook,
  invalidOption,
  invalidOptions,
  isNonEmptyString,
  jsonOf,
  nonEmptyText,
  oneOf,
  optional,
  restrictionChecks,
  timeoutCheck,
  validOptions,
} from "./checks.js";
import { failure, messageOf, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import type { RefusalWords } from "./refusal.js";
import { credentialsHint, refusalOf } from "./refusal.js";
import {
  called,
  headerRecord,
  perFile,
  randomKey,
  recordOption,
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

const checkOptions = <Meta, Input>(options: HttpUploadOptions<Meta, Input>) =>
  Result.all({
    ...restrictionChecks(options),
    body: optional(
      options.body,
      oneOf(
        "body",
        ["multipart", "raw"],
        'Pass "multipart" to send the file in a form, or "raw" to send the file alone as the request body.'
      )
    ),
    credentials: credentialsCheck(options.credentials),
    errorMessage: optional(
      options.errorMessage,
      hook(
        "errorMessage",
        "Pass a function that returns the message to show when the endpoint refuses an upload."
      )
    ),
    field: optional(
      options.field,
      nonEmptyText(
        "field",
        'Pass the name of the form field the endpoint reads the file from, such as "file".'
      )
    ),
    fields: optional(
      options.fields,
      hook(
        "fields",
        "Pass a function that returns the form fields to send with each file."
      )
    ),
    method: optional(
      options.method,
      oneOf(
        "method",
        ["PATCH", "POST", "PUT"],
        'Pass the HTTP method the endpoint takes, such as "PUT".'
      )
    ),
    timeout: timeoutCheck(options.timeout),
    url:
      isNonEmptyString(options.url) || Predicate.isFunction(options.url)
        ? Result.succeed(options.url)
        : invalidOption(
            "url",
            "is not a non-empty string or a function",
            'Pass the endpoint URL, such as "/api/upload", or a function that returns the URL for each file.'
          ),
  }).pipe(
    Result.flatMap((checked) =>
      checked.body === "raw" &&
      (checked.field !== undefined || checked.fields !== undefined)
        ? invalidOptions(
            "a raw body sends the file alone, so it has no form fields. Remove field and fields, or send a multipart body"
          )
        : Result.succeed(checked)
    )
  );

const fieldsProblem = (detail: string) =>
  serverFailure(
    `sendwich/client could not build the form fields from the fields option of httpUpload: ${detail}. Return an object of field names to string values.`
  );

const urlProblem = (detail: string) =>
  serverFailure(
    `sendwich/client could not get the upload url from the url option of httpUpload: ${detail}. Return the url to send the file to, such as "/api/photos/" plus the file's name.`
  );

const unresolved = (url: string) => () =>
  serverFailure(
    `sendwich/client cannot resolve the url "${url}" of httpUpload. Outside the browser, pass an absolute url such as "https://api.example.com/photos".`
  );

const headersProblem = (detail: string) =>
  serverFailure(
    `sendwich/client could not build request headers from the headers option of httpUpload: ${detail}. Return an object of header names to string values.`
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

const denied = (data: Json | null): Option.Option<string> =>
  Predicate.hasProperty(data, "deny") && isNonEmptyString(data.deny)
    ? Option.some(data.deny)
    : Option.none();

const named = (data: Json | null): Option.Option<string> => {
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
  readonly hinted: boolean;
  readonly threw: Option.Option<string>;
}

const refusalWords = (
  place: string,
  data: Json | null,
  { appWorded, hinted, threw }: Wording
): RefusalWords => ({
  badInput: "Check the fields and the file the endpoint expects.",
  forbidden: appWorded ? undefined : credentialsHint,
  refused:
    "Check that the url, method and body options match what the endpoint expects.",
  retried: (status) => status === 429,
  said: (sentence) =>
    [
      `The upload endpoint ${place} ${sentence}`,
      ...Option.toArray(
        threw.pipe(
          Option.map(
            (reason) =>
              `The errorMessage option threw: ${reason}, so sendwich showed ${Option.isSome(denied(data)) ? "the endpoint's deny" : "its own message"}. Fix errorMessage, or return undefined to keep that message.`
          )
        )
      ),
      ...(hinted && !appWorded && Option.isSome(named(data))
        ? [
            'To show the user a message of your own, answer { deny: "…" } or pass errorMessage.',
          ]
        : []),
      ...Option.toArray(
        Option.orElse(denied(data), () => named(data)).pipe(
          Option.map((text) => `It said: ${text}`)
        )
      ),
    ].join(" "),
  timeout: "Try again.",
  tooLarge: "Send a smaller file, or raise the endpoint's body size limit.",
});

export const httpUpload = <Result = unknown, Meta = NoMeta, Input = undefined>(
  options: HttpUploadOptions<Meta, Input>
): UploadHandle<Result, Meta, Input> => {
  const parsed = validOptions("httpUpload", checkOptions(options));

  const raw = parsed.body === "raw";
  const transport = transportFor();
  const keys = perFile<string>();

  const { errorMessage = constUndefined } = options;

  const read = (reply: Reply): Result =>
    // SAFETY: Result is what the caller states its own backend answers, and sendwich cannot check that, so the parsed body stands as a Result.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Result exists only in the caller's type arguments, so no runtime value can show it is unknown
    Option.getOrElse(jsonOf(reply.text), () =>
      reply.text === "" ? null : reply.text
    ) as Result;

  const refused = (reply: Reply, url: URL) =>
    Effect.gen(function* refuse() {
      const custom = yield* Effect.tryPromise(() =>
        Promise.resolve(errorMessage(responseOf(reply)))
      ).pipe(Effect.result);

      const data = Option.getOrNull(jsonOf(reply.text));

      const returned = Result.getOrUndefined(custom);

      const message = isNonEmptyString(returned)
        ? Option.some(returned)
        : denied(data);

      const appWorded = Option.isSome(message);

      const facts = refusalOf(
        reply.status,
        data,
        refusalWords(placeOf(url), data, {
          appWorded,
          hinted: options.errorMessage === undefined,
          threw: Result.match(custom, {
            onFailure: ({ cause }) => Option.some(messageOf(cause)),
            onSuccess: () => Option.none(),
          }),
        })
      );

      return yield* failure(facts, Option.getOrUndefined(message));
    });

  const headersFor = (context: Context<Meta, Input>) =>
    recordOption(options.headers, context, headersProblem).pipe(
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
          Option.liftPredicate(isNonEmptyString),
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
        run: (report) =>
          Effect.gen(function* send() {
            const url = yield* urlFor(context);

            const body = raw
              ? file
              : formOf(
                  parsed.field ?? "file",
                  yield* recordOption(options.fields, context, fieldsProblem),
                  file
                );

            const reply = yield* transport({
              body,
              credentials: parsed.credentials ?? "same-origin",
              headers: yield* headersFor(context),
              method: parsed.method ?? "POST",
              onLoaded: (loaded) => {
                report.loaded(Math.min(loaded, file.size));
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
    resumable: false,
  };

  return looseHandle({
    attempts: 1,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
};
