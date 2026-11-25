import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { DetailedError, Upload, defaultOptions } from "tus-js-client";
import type { UrlStorage } from "tus-js-client";

import { restrictionsOf } from "#protocol";

import type { ErrorFacts, UploadFailure } from "./failure.js";
import { failure, serverFailure } from "./failure.js";
import { looseHandle } from "./handle.js";
import { defaultMessages } from "./lifecycle.js";
import {
  atLeastOne,
  called,
  headerRecord,
  hook,
  jsonOf,
  requestFields,
  restrictionFields,
  stringRecord,
} from "./shared.js";
import type { Plan, PreparedFile, Strategy } from "./strategy.js";
import { placeOf, resolveUrl } from "./transport.js";
import type {
  NoMeta,
  TusResult,
  TusUploadContext,
  TusUploadOptions,
  UploadHandle,
} from "./types.js";

type Context<Meta, Input> = Omit<TusUploadContext<Meta, Input>, "signal">;

const tusHeaders = new Set([
  "content-type",
  "tus-resumable",
  "upload-concat",
  "upload-defer-length",
  "upload-length",
  "upload-metadata",
  "upload-offset",
  "x-http-method-override",
]);

const metadataKey = /^[^\s,]+$/u;

const metadataRecord = [
  Schema.Record(Schema.String, Schema.String).check(
    Schema.makeFilter((record) =>
      Object.keys(record).every((key) => metadataKey.test(key))
    )
  ),
  "it did not return an object of string values whose keys are not empty and hold no space or comma",
] as const;

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    ...Struct.omit(restrictionFields, ["timeout"]),
    chunkSize: Schema.optionalKey(atLeastOne),
    endpoint: Schema.NonEmptyString,
    headers: requestFields.headers,
    metadata: Schema.optionalKey(hook),
  })
);

const headersProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build request headers from the headers option of tusUpload: ${detail}. Return an object of header names to string values.`
  );

const metadataProblem = (detail: string) =>
  serverFailure(
    `puppy/client could not build the upload metadata from the metadata option of tusUpload: ${detail}. Return an object of metadata keys to string values.`
  );

const reservedHeaders = (names: readonly string[]) =>
  serverFailure(
    `puppy/client cannot send the headers ${names.join(", ")} from the headers option of tusUpload, because tus-js-client sets them on each request. Remove them from headers.`
  );

const unresolved = (endpoint: string) => () =>
  serverFailure(
    `puppy/client cannot resolve the endpoint "${endpoint}" of tusUpload. Pass an absolute url such as "https://tus.example.com/files/".`
  );

const sampledBytes = 65_536;

const hex = (digest: ArrayBuffer) =>
  Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const contentOf = (file: File) =>
  Effect.tryPromise(() =>
    new Blob([
      file.slice(0, sampledBytes),
      file.slice(Math.max(sampledBytes, file.size - sampledBytes)),
    ]).arrayBuffer()
  ).pipe(
    Effect.flatMap((bytes) =>
      Effect.tryPromise(() => crypto.subtle.digest("SHA-256", bytes))
    ),
    Effect.map(hex),
    Effect.option
  );

const bestEffort = (storage: UrlStorage): UrlStorage => ({
  addUpload: (fingerprint, upload) =>
    Effect.runPromise(
      Effect.tryPromise(() => storage.addUpload(fingerprint, upload)).pipe(
        Effect.orElseSucceed(() => "")
      )
    ),
  findAllUploads: () => storage.findAllUploads(),
  findUploadsByFingerprint: (fingerprint) =>
    storage.findUploadsByFingerprint(fingerprint),
  removeUpload: (key) => storage.removeUpload(key),
});

const retriedStatuses = new Set([409, 423, 429]);

const refusalOf = (
  status: number,
  data: Schema.Json,
  said: (sentence: string) => string
): ErrorFacts => {
  switch (status) {
    case 400:
    case 422: {
      return {
        code: "bad_input",
        data,
        detail: said(
          `refused the upload as bad input (status ${status}). Check the metadata and headers the endpoint expects.`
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
          `refused the upload (status ${status}). Check that the headers option sends the credentials the endpoint expects.`
        ),
        retryable: false,
      };
    }

    case 408: {
      return {
        code: "timeout",
        detail: said("timed out waiting for the upload (status 408)."),
        retryable: true,
      };
    }

    case 413: {
      return {
        code: "too_large",
        detail: said(
          "refused the file as too large (status 413). Send a smaller file, or raise the endpoint's maximum upload size."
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
      const retryable = retriedStatuses.has(status) || status >= 500;

      return {
        code: "server",
        detail: said(
          retryable
            ? `answered ${status}. Try again later.`
            : `answered ${status}. Check that the endpoint option names a tus server.`
        ),
        retryable,
      };
    }
  }
};

const failureOf = (error: Error, place: string): UploadFailure => {
  if (!(error instanceof DetailedError)) {
    return serverFailure(
      `puppy/client could not upload to the tus endpoint ${place}. tus-js-client said: ${error.message}. tusUpload runs in the browser, so call it from page code.`
    );
  }

  const said = (sentence: string) =>
    `The tus endpoint ${place} ${sentence} tus-js-client said: ${error.message}`;

  const response = error.originalResponse;

  if (response === null) {
    return failure({
      code: "network",
      detail: said(
        "could not be reached. Check the connection, and that the endpoint's CORS headers allow this origin and the headers tusUpload sends, and expose Location, Upload-Offset and Upload-Length."
      ),
      retryable: true,
    });
  }

  return failure(
    refusalOf(
      response.getStatus(),
      Option.getOrNull(jsonOf(response.getBody())),
      said
    )
  );
};

export const tusUpload = <Meta = NoMeta, Input = undefined>(
  options: TusUploadOptions<Meta, Input>
): UploadHandle<TusResult, Meta, Input> => {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(`puppy tusUpload options are not valid: ${issue.message}`)
    )
  );

  const { headers, metadata } = options;

  const headersFor = (context: Context<Meta, Input>) =>
    (Predicate.isFunction(headers)
      ? called(
          (signal) => headers({ ...context, signal }),
          headersProblem,
          stringRecord
        )
      : Effect.succeed(headers ?? {})
    ).pipe(
      Effect.flatMap((custom) => headerRecord(headersProblem, custom)),
      Effect.flatMap((record) => {
        const taken = Object.keys(record).filter((name) =>
          tusHeaders.has(name)
        );

        return taken.length === 0
          ? Effect.succeed(record)
          : Effect.fail(reservedHeaders(taken));
      })
    );

  const metadataFor = (context: Context<Meta, Input>) =>
    (metadata === undefined
      ? Effect.succeed({})
      : called(
          (signal) => metadata({ ...context, signal }),
          metadataProblem,
          metadataRecord
        )
    ).pipe(
      Effect.map((custom) => ({
        ...Object.fromEntries(
          (
            [
              ["filename", context.file.name],
              ["filetype", context.file.type],
            ] as const
          ).filter(([, value]) => value !== "")
        ),
        ...custom,
      }))
    );

  const planOf = (prepared: PreparedFile<Meta>, input: Input) =>
    Effect.gen(function* planFile() {
      const { file, meta, relativePath } = prepared;
      const context: Context<Meta, Input> = { file, input, meta, relativePath };
      const metadataOnce = yield* Effect.cached(metadataFor(context));

      const plan: Plan<TusResult> = {
        run: (onLoaded) =>
          Effect.gen(function* send() {
            const endpoint = yield* resolveUrl(
              parsed.endpoint,
              unresolved(parsed.endpoint)
            );

            const place = placeOf(endpoint);

            const sent = yield* headersFor(context);
            const described = yield* metadataOnce;
            const done = yield* Deferred.make<TusResult, UploadFailure>();

            const content = yield* contentOf(file);

            const fingerprint = JSON.stringify([
              "puppy",
              endpoint.href,
              file.name,
              file.type,
              file.size,
              file.lastModified,
              relativePath,
              Option.getOrNull(content),
            ]);

            const upload = new Upload(file, {
              chunkSize: parsed.chunkSize ?? Number.POSITIVE_INFINITY,
              endpoint: endpoint.href,
              fingerprint: () => Promise.resolve(fingerprint),
              headers: sent,
              metadata: described,
              onError: (error) => {
                Deferred.doneUnsafe(done, Effect.fail(failureOf(error, place)));
              },
              onProgress: (loaded) => {
                onLoaded(loaded);
              },
              onSuccess: () => {
                Deferred.doneUnsafe(
                  done,
                  Effect.fromNullishOr(upload.url).pipe(
                    Effect.mapBoth({
                      onFailure: () =>
                        serverFailure(
                          `tus-js-client finished the upload to ${place} without an upload url. Check that the endpoint answers each creation with a Location header.`
                        ),
                      onSuccess: (url) => ({ url }),
                    })
                  )
                );
              },
              removeFingerprintOnSuccess: true,
              retryDelays: null,
              storeFingerprintForResuming: Option.isSome(content),
              urlStorage: bestEffort(defaultOptions.urlStorage),
            });

            const previous = yield* Effect.tryPromise(() =>
              upload.findPreviousUploads()
            ).pipe(Effect.orElseSucceed(() => []));

            const found = previous.find((stored) =>
              Equal.equals(stored.metadata, described)
            );

            return yield* Effect.sync(() => {
              if (found !== undefined) {
                upload.resumeFromPreviousUpload(found);
              }

              upload.start();
            }).pipe(
              Effect.andThen(Deferred.await(done)),
              Effect.onInterrupt(() => Effect.promise(() => upload.abort()))
            );
          }),
      };

      return [prepared.id, plan] as const;
    });

  const strategy: Strategy<TusResult, Meta, Input> = {
    prepare: ({ files, input }) =>
      Effect.all(files.map((prepared) => planOf(prepared, input))).pipe(
        Effect.map((plans) => new Map(plans))
      ),
    restrictions: restrictionsOf(parsed),
    resumable: true,
  };

  return looseHandle({
    attempts: 3,
    messages: { ...defaultMessages, ...options.messages },
    strategy,
  });
};
