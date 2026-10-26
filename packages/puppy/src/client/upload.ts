import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { absurd, identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";

import type {
  FileRejection,
  Json,
  RestrictionConfig,
  RouteConfigJson,
  WireError,
} from "#protocol";
import {
  authorizeResponse,
  checkFile,
  completedResponse,
  decodeJson,
  routeConfigJson,
  routeParam,
  wireError,
} from "#protocol";

import { serverFailure, UploadFailure } from "./failure.js";
import type { Reply } from "./transport.js";
import { Transport } from "./transport.js";
import type {
  CompletedFile,
  FailedFile,
  Progress,
  Rejection,
  UploadError,
  UploadResult,
} from "./types.js";

export interface CachedConfig {
  readonly etag: string;
  readonly config: RouteConfigJson;
}

export interface Batch {
  readonly url: string;
  readonly route: string;
  readonly files: readonly File[];
  readonly input: unknown;
  readonly meta: ((file: File) => Json) | undefined;
  readonly onProgress: ((progress: Progress) => void) | undefined;
  readonly cache: Ref.Ref<Option.Option<CachedConfig>>;
  readonly ids: Ref.Ref<number>;
}

export type Outcome = UploadResult<Json, Json, Json>;

interface Entry {
  readonly id: string;
  readonly file: File;
}

const concurrency = 3;

const fromWire = (error: WireError): UploadError<Json> => {
  switch (error.code) {
    case "bad_input":
    case "forbidden": {
      return {
        code: error.code,
        data: error.data,
        message: error.message,
        retryable: false,
      };
    }

    case "invalid_type":
    case "too_large": {
      const { code, hint, message } = error;

      return hint === undefined
        ? { code, message, retryable: false }
        : { code, hint, message, retryable: false };
    }

    case "expired":
    case "server": {
      return {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      };
    }

    case "timeout": {
      return { code: error.code, message: error.message, retryable: true };
    }

    default: {
      return absurd(error);
    }
  }
};

const errorOf = (reply: Reply): UploadError<Json> =>
  Result.match(decodeJson(wireError)(reply.text), {
    onFailure: (): UploadError<Json> =>
      reply.status === 413
        ? {
            code: "too_large",
            hint: "PLATFORM_LIMIT",
            message: `A proxy or platform in front of the upload endpoint refused the body as too large (status 413). Raise its body size limit.`,
            retryable: false,
          }
        : {
            code: "server",
            message: `The upload endpoint answered ${reply.status} without a puppy error body. Check that the url points at the puppy router.`,
            retryable: reply.status >= 500,
          },
    onSuccess: fromWire,
  });

const read = <A, I>(schema: Schema.Codec<A, I>, reply: Reply) =>
  reply.status === 200
    ? Effect.fromResult(decodeJson(schema)(reply.text)).pipe(
        Effect.mapError((decode) =>
          serverFailure(
            `The upload endpoint answered with a body puppy cannot read: ${decode.message}`
          )
        )
      )
    : Effect.fail(new UploadFailure({ error: errorOf(reply) }));

const endpointOf = (url: string) =>
  Effect.try({
    catch: () =>
      serverFailure(
        `puppy/client cannot resolve the url "${url}". Outside the browser, pass an absolute url such as "http://localhost:3000/api/upload" to createClient.`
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

const routeConfig = (batch: Batch, endpoint: URL) =>
  Effect.gen(function* fetchRouteConfig() {
    const transport = yield* Transport;
    const cached = yield* Ref.get(batch.cache);

    const reply = yield* transport.send(
      new Request(endpoint, {
        headers: Option.match(cached, {
          onNone: () => ({}),
          onSome: ({ etag }) => ({ "if-none-match": etag }),
        }),
      })
    );

    const config =
      reply.status === 304 && Option.isSome(cached)
        ? cached.value.config
        : yield* read(routeConfigJson, reply);

    if (reply.etag !== null) {
      yield* Ref.set(batch.cache, Option.some({ config, etag: reply.etag }));
    }

    return yield* Record.get(config, batch.route).pipe(
      Effect.fromOption,
      Effect.mapError(() =>
        serverFailure(
          `The upload endpoint has no route named "${batch.route}". Its routes are ${Record.keys(config).join(", ")}.`
        )
      )
    );
  });

const rejectionOf = (
  config: RestrictionConfig,
  { file, id }: Entry,
  rejection: FileRejection
): Rejection => {
  if (rejection.reason === "size") {
    return {
      file,
      id,
      maxSize: rejection.maxSize,
      message: `${file.name} is ${file.size} bytes, over the limit of ${rejection.maxSize} bytes.`,
      reason: "size",
      size: file.size,
    };
  }

  const accept = config.accept.map((rule) => rule.pattern);

  return {
    accept,
    file,
    id,
    message: `${file.name} is not an accepted type. Accepted types: ${accept.join(", ")}.`,
    reason: "type",
  };
};

const screen = (config: RestrictionConfig, entries: readonly Entry[]) => {
  const [passed, refused] = Array.partition(entries, (entry) =>
    Result.mapError(checkFile(config, entry.file), (rejection) =>
      rejectionOf(config, entry, rejection)
    ).pipe(Result.map(() => entry))
  );

  const overflow = passed
    .slice(config.maxFiles)
    .map(({ file, id }): Rejection => ({
      file,
      id,
      maxFiles: config.maxFiles,
      message: `${file.name} was left out. This upload takes at most ${config.maxFiles} ${config.maxFiles === 1 ? "file" : "files"}.`,
      reason: "count",
    }));

  return {
    accepted: passed.slice(0, config.maxFiles),
    rejections: [...refused, ...overflow],
  };
};

const relativePathOf = (file: File): string | null =>
  Predicate.hasProperty(file, "webkitRelativePath") &&
  Predicate.isString(file.webkitRelativePath) &&
  file.webkitRelativePath !== ""
    ? file.webkitRelativePath
    : null;

const authorize = (batch: Batch, endpoint: URL, accepted: readonly Entry[]) =>
  Effect.gen(function* authorizeBatch() {
    const transport = yield* Transport;

    const { body, prepared } = yield* Effect.try({
      catch: () =>
        serverFailure(
          "puppy/client could not send input and meta as JSON. Make the meta function return JSON values, and pass JSON input."
        ),
      try: () => {
        const withMeta = accepted.map((entry) => ({
          entry,
          meta: batch.meta?.(entry.file) ?? {},
        }));

        return {
          body: JSON.stringify({
            files: withMeta.map(({ entry: { file }, meta }) => ({
              meta,
              name: file.name,
              relativePath: relativePathOf(file),
              size: file.size,
              type: file.type,
            })),
            input: batch.input,
          }),
          prepared: withMeta,
        };
      },
    });

    const target = new URL(endpoint);

    target.searchParams.set(routeParam, batch.route);

    const reply = yield* transport.send(
      new Request(target, {
        body,
        headers: {
          "content-type": "application/json",
          origin: endpoint.origin,
        },
        method: "POST",
      })
    );

    const { files } = yield* read(authorizeResponse, reply);

    if (files.length !== accepted.length) {
      return yield* serverFailure(
        `The upload endpoint authorized ${files.length} files for ${accepted.length} sent.`
      );
    }

    const targets = yield* Effect.all(
      files.map((grant) =>
        Effect.try({
          catch: () =>
            serverFailure(
              `The upload endpoint authorized an upload target puppy cannot read: "${grant.target.url}". Check that the url points at the puppy router.`
            ),
          try: () => ({
            token: grant.token,
            url: new URL(grant.target.url, endpoint),
          }),
        })
      )
    );

    return Array.zipWith(prepared, targets, (file, grant) => ({
      ...file,
      grant,
    }));
  });

const progressOf = (
  sizes: readonly number[],
  onProgress: ((progress: Progress) => void) | undefined,
  clock: Clock.Clock
) => {
  const loaded = sizes.map(() => 0);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const started = clock.currentTimeMillisUnsafe();

  return (index: number) => (bytes: number) => {
    loaded[index] = bytes;

    const sent = loaded.reduce((sum, size) => sum + size, 0);
    const seconds = (clock.currentTimeMillisUnsafe() - started) / 1000;
    const bytesPerSecond = seconds > 0 ? Math.round(sent / seconds) : 0;

    onProgress?.({
      bytesPerSecond,
      eta: bytesPerSecond > 0 ? (total - sent) / bytesPerSecond : null,
      loaded: sent,
      percent: total === 0 ? 100 : Math.floor((sent * 100) / total),
      total,
    });
  };
};

const putFile = (
  {
    entry: { file, id },
    grant,
    meta,
  }: {
    readonly entry: Entry;
    readonly meta: Json;
    readonly grant: { readonly token: string; readonly url: URL };
  },
  onLoaded: (loaded: number) => void
): Effect.Effect<
  Result.Result<CompletedFile<Json, Json>, FailedFile<Json, Json>>,
  never,
  Transport
> => {
  const base = {
    id,
    meta,
    name: file.name,
    preview: null,
    relativePath: relativePathOf(file),
    size: file.size,
    type: file.type,
  };

  return Transport.pipe(
    Effect.flatMap((transport) =>
      transport.put({
        file,
        onLoaded,
        token: grant.token,
        url: grant.url,
      })
    ),
    Effect.flatMap((reply) => read(completedResponse, reply)),
    Effect.match({
      onFailure: ({ error }) =>
        Result.fail({ ...base, attempts: 1, error, status: "failed" as const }),
      onSuccess: (done) =>
        Result.succeed({
          ...base,
          key: done.key,
          ref: done.ref,
          result: done.result,
          status: "complete" as const,
          url: done.url,
        }),
    })
  );
};

export const uploadBatch = (
  batch: Batch
): Effect.Effect<Outcome, never, Transport> =>
  Effect.gen(function* uploadFiles() {
    const endpoint = yield* endpointOf(batch.url);
    const config = yield* routeConfig(batch, endpoint);

    const entries = yield* Effect.all(
      batch.files.map((file) =>
        Ref.getAndUpdate(batch.ids, (id) => id + 1).pipe(
          Effect.map((id): Entry => ({ file, id: `file-${id}` }))
        )
      )
    );

    const { accepted, rejections } = screen(config, entries);

    if (accepted.length === 0) {
      return { completed: [], error: null, failed: [], rejections };
    }

    return yield* Effect.gen(function* sendFiles() {
      const authorized = yield* authorize(batch, endpoint, accepted);
      const clock = yield* Clock.Clock;

      const report = progressOf(
        accepted.map(({ file }) => file.size),
        batch.onProgress,
        clock
      );

      const settled = yield* Effect.all(
        authorized.map((file, index) => putFile(file, report(index))),
        { concurrency }
      );

      const [completed, failed] = Array.partition(settled, identity);

      return { completed, error: null, failed, rejections };
    }).pipe(
      Effect.catchTag("UploadFailure", ({ error }) =>
        Effect.succeed({ completed: [], error, failed: [], rejections })
      )
    );
  }).pipe(
    Effect.catchTag("UploadFailure", ({ error }) =>
      Effect.succeed({ completed: [], error, failed: [], rejections: [] })
    )
  );

const abortedBy = (signal: AbortSignal) =>
  Effect.callback<never>((resume) => {
    const abort = () => {
      resume(Effect.die(signal.reason));
    };

    signal.addEventListener("abort", abort, { once: true });

    if (signal.aborted) {
      abort();
    }

    return Effect.sync(() => {
      signal.removeEventListener("abort", abort);
    });
  });

export const withSignal = <A, R>(
  program: Effect.Effect<A, never, R>,
  signal: AbortSignal | undefined
): Effect.Effect<A, never, R> =>
  signal === undefined ? program : Effect.raceFirst(abortedBy(signal), program);
