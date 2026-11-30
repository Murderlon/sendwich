import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { Restrictions } from "#protocol";
import {
  contentTypeOf,
  keyClash,
  labelOf,
  mediaTypeOf,
  objectUrl,
  partSizeOf,
  partsOf,
  presign,
  requestOf,
  restrictionsOf,
  sizeTexts,
} from "#protocol";
import type {
  CompleteRequest,
  FileClaim,
  OpenRequest,
  RefusalBody,
  RefusalIssue,
  RouteTypes,
  SignRequest,
  Size,
  StartRequest,
} from "#protocol/types";

import type { Grant } from "./grant.js";
import { GrantRefused, openGrant, sealGrant } from "./grant.js";
import { createUpload } from "./s3.js";
import {
  acceptSchema,
  completeRequest,
  keySchema,
  openRequest,
  requestType,
  signRequest,
  sizeSchema,
  startRequest,
} from "./schemas.js";
import type {
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "./standard-schema.js";
import { UploadRefusedError } from "./upload-refused.js";
import { storedUpload, unverified, verifyUpload } from "./verify.js";

export interface S3Keys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
}

export interface S3Bucket {
  readonly endpoint: string;
  readonly region: string;
  readonly credentials: S3Keys | (() => S3Keys | Promise<S3Keys>);
}

export interface ClaimedFile<Meta = undefined> extends FileClaim {
  readonly relativePath: string | null;
  readonly meta: Meta;
}

export interface UploadBatch<Input, Meta = undefined> {
  readonly files: readonly ClaimedFile<Meta>[];
  readonly input: Input;
  readonly request: Request;
}

export type Authorization<Meta = undefined> =
  | {
      readonly key: (file: ClaimedFile<Meta>) => string;
      readonly owner: string;
      readonly deny?: never;
    }
  | { readonly deny: string; readonly key?: never; readonly owner?: never };

type ReadUrl = (
  key: string,
  options?: { readonly expiresIn?: number | undefined }
) => Promise<string>;

export interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly type: string;
  readonly etag: string;
}

export interface VerifiedUpload<Meta = undefined> extends StoredObject {
  readonly meta: Meta;
}

export interface Uploaded<Meta = undefined> {
  readonly object: StoredObject;
  readonly owner: string;
  readonly request: Request;
  readonly url: ReadUrl;
  readonly meta: Meta;
}

export interface S3HandlerOptions<
  Input,
  Context,
  Data = never,
  Sent = Input,
  Meta = undefined,
  SentMeta = never,
> {
  readonly name: string;
  readonly accept?: readonly string[];
  readonly maxSize?: Size;
  readonly maxFiles?: number;
  readonly bucket: S3Bucket;
  readonly secret: string;
  readonly input?: StandardSchemaV1<Sent, Input>;
  readonly meta?: StandardSchemaV1<SentMeta, Meta>;
  readonly authorize: (
    batch: UploadBatch<Input, Meta>,
    context: Context
  ) => Authorization<Meta> | Promise<Authorization<Meta>>;
  readonly onUploaded?: (
    uploaded: Uploaded<Meta>,
    context: Context
  ) => Data | Promise<Data>;
}

type ContextArgument<Context> = undefined extends Context
  ? [context?: Context]
  : [context: Context];

export interface S3Handler<
  Context,
  Input = undefined,
  Data = never,
  SentMeta = never,
  Meta = undefined,
> extends RouteTypes<Input, Data, SentMeta> {
  (request: Request, ...context: ContextArgument<Context>): Promise<Response>;
  readonly verify: (
    token: string,
    check: { readonly owner: string }
  ) => Promise<VerifiedUpload<Meta>>;
  readonly url: ReadUrl;
}

const minimumSecretBytes = 32;

const grantLifetime = 24 * 60 * 60 * 1000;

const urlLifetime = 15 * 60;

const readLifetime = 60 * 60;

const maxReadLifetime = 7 * 24 * 60 * 60;

const s3Keys = Schema.Struct({
  accessKeyId: Schema.NonEmptyString,
  secretAccessKey: Schema.NonEmptyString,
  sessionToken: Schema.optional(Schema.NonEmptyString),
});

const decodeKeys = Schema.decodeUnknownEffect(s3Keys);

const maxObjectSize = 5 * 1024 ** 4;

const maxBodyBytes = 16 * 1024 ** 2;

const maxPutSize = 5 * 1024 ** 3;

const maxMetaBytes = 4096;

const nameEachRoute =
  'Give each route its own name, such as "avatars", so that a grant from one route never runs the onUploaded or verify of another.';

const standardSchema = Schema.declare(
  (value): value is StandardSchemaV1 =>
    Predicate.hasProperty(value, "~standard") &&
    Predicate.isObject(value["~standard"]),
  { expected: "a Standard Schema, such as a Zod, Valibot or Effect schema" }
);

const decodeOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    accept: Schema.optionalKey(acceptSchema),
    authorize: Schema.declare(Predicate.isFunction, {
      expected: "a function",
    }),
    bucket: Schema.Struct({
      credentials: Schema.Union([
        s3Keys,
        Schema.declare(Predicate.isFunction, { expected: "a function" }),
      ]),
      endpoint: Schema.URLFromString,
      region: Schema.NonEmptyString,
    }),
    input: Schema.optionalKey(standardSchema),
    maxFiles: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    ),
    maxSize: Schema.optionalKey(sizeSchema),
    meta: Schema.optionalKey(standardSchema),
    name: Schema.String.check(
      Schema.makeFilter(
        (name: string) => name !== "" || `it is empty. ${nameEachRoute}`
      )
    ).annotateKey({ messageMissingKey: `name is missing. ${nameEachRoute}` }),
    onUploaded: Schema.optionalKey(
      Schema.declare(Predicate.isFunction, { expected: "a function" })
    ),
    secret: Schema.String.check(
      Schema.makeFilter(
        (secret: string) =>
          new TextEncoder().encode(secret).length >= minimumSecretBytes ||
          `it has ${new TextEncoder().encode(secret).length} bytes, and sendwich needs at least ${minimumSecretBytes}. Generate one with \`openssl rand -base64 32\` and pass it from an environment variable such as SENDWICH_SECRET.`
      )
    ),
  })
);

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json));

const decodeType = Schema.decodeUnknownEffect(requestType);

const decodeStart = Schema.decodeUnknownEffect(startRequest);

const decodeOpen = Schema.decodeUnknownEffect(openRequest);

const decodeSign = Schema.decodeUnknownEffect(signRequest);

const decodeComplete = Schema.decodeUnknownEffect(completeRequest);

const isKeyFunction = (
  value: unknown
): value is (file: ClaimedFile<unknown>) => string =>
  Predicate.isFunction(value);

const decodeAuthorization = Schema.decodeUnknownResult(
  Schema.Union([
    Schema.Struct({ deny: Schema.String }),
    Schema.Struct({
      key: Schema.declare(isKeyFunction, { expected: "a function" }),
      owner: Schema.NonEmptyString,
    }),
  ])
);

const decodeKey = Schema.decodeUnknownResult(keySchema);

const decodeReadOptions = Schema.decodeUnknownResult(
  Schema.Struct({
    expiresIn: Schema.optional(
      Schema.Finite.check(
        Schema.makeFilter(
          (seconds: number) =>
            (Number.isInteger(seconds) &&
              seconds >= 1 &&
              seconds <= maxReadLifetime) ||
            `expiresIn is ${seconds}, and url takes a whole number of seconds from 1 to ${maxReadLifetime} (7 days), such as 3600 for an hour.`
        )
      )
    ),
  })
);

class Refusal extends Data.TaggedError("Refusal")<{
  readonly status: number;
  readonly body: RefusalBody;
}> {}

const refusalMessages: Readonly<Record<RefusalBody["code"], string>> = {
  bad_input: "The upload was refused. Check the file and try again.",
  forbidden: "The upload was not allowed. Try again.",
  invalid_type: "This type of file is not accepted.",
  not_stored: "The upload did not finish. Try again.",
  too_large: "This file is too large to upload.",
};

const invalidDetailsMessage =
  "Some details for this upload are missing or not valid.";

const refuse = (
  status: number,
  code: RefusalBody["code"],
  detail: string,
  message: string = refusalMessages[code]
) => new Refusal({ body: { code, detail, message }, status });

const refuseDetails = (detail: string, issues: readonly RefusalIssue[]) =>
  new Refusal({
    body: { code: "bad_input", detail, issues, message: invalidDetailsMessage },
    status: 400,
  });

const badBody = (detail: string) =>
  refuse(
    400,
    "bad_input",
    `sendwich/server could not read this request: ${detail}. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`
  );

const misuse = (message: string) =>
  Effect.die(new TypeError(`sendwich s3Handler: ${message}`));

const pathOf = (path: StandardSchemaV1Issue["path"]) =>
  (path ?? []).map((segment) => {
    const key = Predicate.isObject(segment) ? segment.key : segment;

    return Predicate.isNumber(key) ? key : String(key);
  });

const issuesOf = (
  file: string | null,
  issues: readonly StandardSchemaV1Issue[]
): readonly RefusalIssue[] =>
  issues.map(({ message, path }) => ({ file, message, path: pathOf(path) }));

const issuesText = (issues: readonly RefusalIssue[]) =>
  issues
    .map(({ message, path }) => {
      const sentence = message.replace(/\.$/u, "");

      return path.length === 0 ? sentence : `${path.join(".")}: ${sentence}`;
    })
    .join("; ");

const parsedWith = <Output, Refused>(
  schema: StandardSchemaV1<unknown, Output> | undefined,
  sent: Schema.Json | undefined,
  refusal: (issues: readonly StandardSchemaV1Issue[]) => Refused
): Effect.Effect<Output, Refused> => {
  if (schema === undefined) {
    // SAFETY: Output defaults to undefined on a route without the schema, so the route passes undefined on and drops what the browser sent.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the absent schema fixes Output to its undefined default
    return Effect.succeed(undefined as Output);
  }

  return Effect.promise(() =>
    Promise.resolve(schema["~standard"].validate(sent))
  ).pipe(
    Effect.flatMap((result) =>
      result.issues === undefined
        ? Effect.succeed(result.value)
        : Effect.fail(refusal(result.issues))
    )
  );
};

type Claim = StartRequest["files"][number];

const jsonBytes = (value: Schema.Json | undefined) =>
  value === undefined
    ? 0
    : new TextEncoder().encode(JSON.stringify(value)).length;

const overLimit = (file: FileClaim, maxSize: number) => {
  const [size, limit] = sizeTexts(file.size, maxSize);

  return refuse(
    400,
    "too_large",
    `${file.name} is ${size}, over the limit of ${limit}. Upload a smaller file.`
  );
};

const checkFiles = (
  restrictions: Restrictions,
  files: readonly FileClaim[]
): Result.Result<void, Refusal> => {
  if (restrictions.maxFiles !== null && files.length > restrictions.maxFiles) {
    return Result.fail(
      refuse(
        400,
        "bad_input",
        `The upload has ${files.length} files, and this route takes at most ${restrictions.maxFiles} at once. Upload fewer files.`
      )
    );
  }

  for (const file of files) {
    const checked = restrictions.check(file);

    if (file.size > maxObjectSize) {
      return Result.fail(
        refuse(
          400,
          "too_large",
          `${file.name} is ${file.size} bytes, and S3 stores objects of at most ${maxObjectSize} bytes (5 TiB). Upload a smaller file.`
        )
      );
    }

    if (Result.isFailure(checked)) {
      return Result.fail(
        checked.failure.reason === "type"
          ? refuse(
              400,
              "invalid_type",
              `${file.name} has ${file.type === "" ? "no valid media type" : `the type "${file.type}"`}, and this route accepts ${restrictions.accept.join(", ")}. Upload a file of an accepted type.`
            )
          : overLimit(file, checked.failure.maxSize)
      );
    }
  }

  return Result.void;
};

const signedHeadersOf = (
  grant: Grant,
  message: SignRequest
): Result.Result<Readonly<Record<string, string>>, Refusal> => {
  if (message.operation === "uploadPart") {
    const parts = partsOf(grant.size, grant.partSize);
    const part = parts[message.partNumber - 1];

    return part === undefined
      ? Result.fail(
          refuse(
            403,
            "forbidden",
            `Part ${message.partNumber} is past the ${parts.length} parts the upload grant covers. Upload the file in parts of ${grant.partSize} bytes.`
          )
        )
      : Result.succeed({ "content-length": String(part.end - part.start) });
  }

  if (message.operation === "putObject") {
    return Result.succeed({
      "content-length": String(grant.size),
      "content-type": grant.type,
    });
  }

  const headers: Readonly<Record<string, string>> = {};

  return Result.succeed(headers);
};

const grantRefusal = ({ reason }: GrantRefused) =>
  refuse(
    403,
    "forbidden",
    reason === "expired"
      ? "The upload grant expired. Retry the file to start the upload again."
      : "The upload grant is not valid for this route. Retry the file to start the upload again."
  );

export function s3Handler<
  Input = undefined,
  Context = undefined,
  Data = never,
  Sent = Input,
  Meta = undefined,
  SentMeta = never,
>(
  options: S3HandlerOptions<Input, Context, Data, Sent, Meta, SentMeta> & {
    readonly onUploaded?: undefined;
  }
): S3Handler<Context, Sent, never, SentMeta, Meta>;
export function s3Handler<
  Input = undefined,
  Context = undefined,
  Data = unknown,
  Sent = Input,
  Meta = undefined,
  SentMeta = never,
>(
  options: S3HandlerOptions<Input, Context, Data, Sent, Meta, SentMeta>
): S3Handler<Context, Sent, NoInfer<Data>, SentMeta, Meta>;
export function s3Handler<Input, Context, Data, Sent, Meta, SentMeta>(
  options: S3HandlerOptions<Input, Context, Data, Sent, Meta, SentMeta>
): S3Handler<Context, Sent, Data, SentMeta, Meta> {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(
          `sendwich s3Handler options are not valid: ${issue.message}`
        )
    )
  );

  const { bucket, secret } = parsed;
  const restrictions = restrictionsOf(parsed);

  const scope = JSON.stringify([
    parsed.name,
    bucket.endpoint.href,
    restrictions.accept.toSorted(Order.String),
    parsed.maxSize ?? null,
  ]);

  const { credentials } = options.bucket;

  const signingKey = Effect.gen(function* signingKey() {
    const keys = Predicate.isFunction(credentials)
      ? yield* Effect.promise(() => Promise.resolve(credentials())).pipe(
          Effect.flatMap(decodeKeys),
          Effect.catchTag("SchemaError", ({ message }) =>
            misuse(
              `bucket.credentials returned keys that are not valid: ${message}. Return { accessKeyId, secretAccessKey, sessionToken? } with non-empty strings.`
            )
          )
        )
      : credentials;

    return {
      accessKeyId: keys.accessKeyId,
      region: bucket.region,
      secretAccessKey: keys.secretAccessKey,
      ...(keys.sessionToken !== undefined && {
        sessionToken: keys.sessionToken,
      }),
    };
  });

  const signedUrl = Effect.fnUntraced(function* signedUrl(
    key: string,
    reading: { readonly expiresIn?: number | undefined } = {}
  ) {
    const named = decodeKey(key);

    if (Result.isFailure(named)) {
      return yield* misuse(
        `url got the key ${JSON.stringify(key)}. Pass a non-empty object key of well-formed Unicode without . or .. segments, such as the key verify answered.`
      );
    }

    const read = decodeReadOptions(reading);

    if (Result.isFailure(read)) {
      return yield* misuse(
        `url options are not valid: ${read.failure.message}`
      );
    }

    const url = yield* presign(yield* signingKey, {
      expiresIn: read.success.expiresIn ?? readLifetime,
      method: "GET",
      url: objectUrl(bucket.endpoint, named.success),
    });

    return url.href;
  });

  const readUrl: ReadUrl = (key, reading) =>
    Effect.runPromise(signedUrl(key, reading));

  const claimedOf = Effect.fnUntraced(function* claimedOf({
    meta,
    ...file
  }: Claim) {
    const label = labelOf(file);
    const bytes = jsonBytes(meta);

    if (bytes > maxMetaBytes) {
      return yield* refuseDetails(
        `The meta of ${label} is ${bytes} bytes of JSON, and this route takes at most ${maxMetaBytes}. Keep large values out of meta, and send an id the backend can look up instead.`,
        [
          {
            file: file.name,
            message: `The details for this file are ${bytes} bytes, over the limit of ${maxMetaBytes} bytes.`,
            path: [],
          },
        ]
      );
    }

    const parsedMeta = yield* parsedWith(
      options.meta,
      structuredClone(meta),
      (schemaIssues) => {
        const issues = issuesOf(file.name, schemaIssues);

        return refuseDetails(
          `The meta of ${label} is not valid: ${issuesText(issues)}. Set meta that matches the meta schema of this route.`,
          issues
        );
      }
    );

    return { ...file, meta: parsedMeta };
  });

  const keyFor = Effect.fnUntraced(function* keyFor(
    keyOf: (file: ClaimedFile<Meta>) => string,
    file: ClaimedFile<Meta>
  ) {
    const named = keyOf(file);
    const key = decodeKey(named);

    if (Result.isFailure(key)) {
      return yield* misuse(
        `the key function returned ${JSON.stringify(named)} for ${labelOf(file)}. Return a non-empty object key of well-formed Unicode without . or .. segments, such as "avatars/<user id>/<random id>".`
      );
    }

    return key.success;
  });

  const grantFile = Effect.fnUntraced(function* grantFile(
    file: Claim,
    key: string,
    owner: string,
    now: number
  ) {
    const grant: Grant = {
      expires: now + grantLifetime,
      key,
      owner,
      partSize: partSizeOf(file.size),
      size: file.size,
      type:
        file.type !== "" && restrictions.acceptsType(file.type)
          ? file.type
          : contentTypeOf(""),
      ...(file.meta !== undefined && { meta: file.meta }),
    };

    return {
      grant: yield* sealGrant(secret, scope, grant),
      key: grant.key,
      partSize: grant.partSize,
    };
  });

  const start = Effect.fnUntraced(function* start(
    message: StartRequest,
    request: Request,
    context: Context
  ) {
    const files = message.files.map(({ meta, ...file }): Claim => ({
      ...file,
      ...(options.meta !== undefined && meta !== undefined && { meta }),
      type: Option.getOrElse(mediaTypeOf(file.type), () => ""),
    }));

    yield* Effect.fromResult(checkFiles(restrictions, files));

    const input = yield* parsedWith(
      options.input,
      message.input,
      (schemaIssues) => {
        const issues = issuesOf(null, schemaIssues);

        return refuseDetails(
          `The upload input is not valid: ${issuesText(issues)}. Pass input that matches the input schema of this route.`,
          issues
        );
      }
    );

    const [claims, refusals] = yield* Effect.partition(files, (claim) =>
      Effect.map(claimedOf(claim), (file) => [claim, file] as const)
    );

    if (refusals.length > 0) {
      return yield* refuseDetails(
        refusals.map(({ body }) => body.detail).join(" "),
        refusals.flatMap(({ body }) => body.issues ?? [])
      );
    }

    const answer = yield* Effect.promise(() =>
      Promise.resolve(
        options.authorize(
          { files: claims.map(([, file]) => file), input, request },
          context
        )
      )
    );

    const authorization = decodeAuthorization(answer);

    if (Result.isFailure(authorization)) {
      return yield* misuse(
        "authorize must return { owner, key }, with the id of the user who uploads as owner and a function that names each file's object as key, or { deny } with the message to show."
      );
    }

    if ("deny" in authorization.success) {
      return yield* refuse(
        403,
        "forbidden",
        `authorize on the s3Handler route ${parsed.name} returned { deny }, so the route refused the batch. Return { owner, key } to let it upload.`,
        authorization.success.deny
      );
    }

    const { key, owner } = authorization.success;

    const named = yield* Effect.all(
      claims.map(([claim, file]) =>
        Effect.map(keyFor(key, file), (fileKey) => [claim, fileKey] as const)
      )
    );

    const clash = keyClash(named, "authorize");

    if (Option.isSome(clash)) {
      return yield* refuse(400, "bad_input", clash.value);
    }

    const now = yield* Clock.currentTimeMillis;

    const granted = yield* Effect.all(
      named.map(([claim, fileKey]) => grantFile(claim, fileKey, owner, now))
    );

    return { complete: options.onUploaded !== undefined, files: granted };
  });

  const urlLifetimeFor = Effect.fnUntraced(function* urlLifetimeFor(
    grant: Grant
  ) {
    const left = Math.floor(
      (grant.expires - (yield* Clock.currentTimeMillis)) / 1000
    );

    return left < 1
      ? yield* grantRefusal(new GrantRefused({ reason: "expired" }))
      : Math.min(urlLifetime, left);
  });

  const open = Effect.fnUntraced(function* open(message: OpenRequest) {
    const grant = yield* openGrant(secret, scope, message.grant).pipe(
      Effect.mapError(grantRefusal)
    );

    const url = yield* presign(yield* signingKey, {
      ...requestOf({ operation: "createMultipartUpload" }),
      expiresIn: yield* urlLifetimeFor(grant),
      headers: { "content-type": grant.type },
      url: objectUrl(bucket.endpoint, grant.key),
    });

    const uploadId = yield* createUpload(url, grant);

    return {
      grant: yield* sealGrant(secret, scope, {
        ...grant,
        uploadId,
      }),
      uploadId,
    };
  });

  const sign = Effect.fnUntraced(function* sign(message: SignRequest) {
    const grant = yield* openGrant(secret, scope, message.grant).pipe(
      Effect.mapError(grantRefusal)
    );

    if (
      message.operation !== "putObject" &&
      message.uploadId !== grant.uploadId
    ) {
      return yield* refuse(
        403,
        "forbidden",
        "The upload grant does not cover this multipart upload. Retry the file to start the upload again."
      );
    }

    if (message.operation === "putObject" && grant.size > maxPutSize) {
      return yield* refuse(
        400,
        "too_large",
        `S3 takes at most ${maxPutSize} bytes (5 GiB) in one PUT, and this file is ${grant.size} bytes. Upload it in parts with the multipart option of s3Upload.`
      );
    }

    const headers = yield* Effect.fromResult(signedHeadersOf(grant, message));

    const url = yield* presign(yield* signingKey, {
      ...requestOf(message),
      expiresIn: yield* urlLifetimeFor(grant),
      headers,
      url: objectUrl(bucket.endpoint, grant.key),
    });

    return {
      headers: Object.fromEntries(
        Object.entries(headers).filter(([name]) => name !== "content-length")
      ),
      url: url.href,
    };
  });

  const complete = Effect.fnUntraced(function* complete(
    message: CompleteRequest,
    request: Request,
    context: Context
  ) {
    const { onUploaded } = options;

    if (onUploaded === undefined) {
      return yield* refuse(
        400,
        "bad_input",
        "This route has no onUploaded, so it confirms no upload. Pass onUploaded to s3Handler to record each finished upload, or point the endpoint option of s3Upload at the route that has it."
      );
    }

    const grant = yield* openGrant(secret, scope, message.grant).pipe(
      Effect.mapError(grantRefusal)
    );

    const meta = yield* parsedWith(options.meta, grant.meta, () =>
      refuse(
        403,
        "forbidden",
        "The meta in the upload grant no longer matches the meta schema of this route. Retry the file to start the upload again."
      )
    );

    const object = yield* storedUpload(
      { endpoint: bucket.endpoint, signingKey },
      grant
    ).pipe(
      Effect.mapError(({ code }) =>
        refuse(
          409,
          "not_stored",
          code === "not_found"
            ? `S3 holds no object at ${grant.key} to match the upload, so the file uploads again.`
            : `The object S3 holds at ${grant.key} does not match the upload, so the file uploads again.`
        )
      )
    );

    const data = yield* Effect.promise(() =>
      Promise.resolve(
        onUploaded(
          { meta, object, owner: grant.owner, request, url: readUrl },
          context
        )
      )
    );

    return { data };
  });

  const handle = Effect.fnUntraced(function* handle(
    request: Request,
    context: Context
  ) {
    const sent = request.body;

    const text = yield* (
      sent === null
        ? Stream.empty
        : Stream.fromReadableStream<Uint8Array, Refusal>({
            evaluate: () => sent,
            onError: () => badBody("the body broke off while it was read"),
          })
    ).pipe(
      Stream.mapAccumEffect(
        () => 0,
        (bytes, chunk) =>
          bytes + chunk.byteLength > maxBodyBytes
            ? Effect.fail(
                refuse(
                  413,
                  "bad_input",
                  `sendwich/server stopped reading the request body past ${maxBodyBytes} bytes (16 MiB). s3Upload sends every file of a batch in one request, so only a batch of tens of thousands of files, or thousands with large meta, reaches this. Upload fewer files at once, or keep meta small.`
                )
              )
            : Effect.succeed([bytes + chunk.byteLength, [chunk]] as const)
      ),
      Stream.mkUint8Array,
      Effect.map((bytes) => new TextDecoder().decode(bytes))
    );

    const body = yield* decodeJson(text).pipe(
      Effect.mapError(() => badBody("the body is not JSON"))
    );

    const unreadable = Effect.mapError(({ message }: Schema.SchemaError) =>
      badBody(message)
    );

    const { type } = yield* decodeType(body).pipe(unreadable);

    if (type === "start") {
      return yield* start(
        yield* decodeStart(body).pipe(unreadable),
        request,
        context
      );
    }

    if (type === "complete") {
      return yield* complete(
        yield* decodeComplete(body).pipe(unreadable),
        request,
        context
      );
    }

    return type === "open"
      ? yield* open(yield* decodeOpen(body).pipe(unreadable))
      : yield* sign(yield* decodeSign(body).pipe(unreadable));
  });

  const route = (request: Request, ...rest: ContextArgument<Context>) =>
    Effect.runPromise(
      handle(
        request,
        // SAFETY: rest holds the context the route passes, and is empty only when Context allows undefined.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rest tuple's conditional type erases Context
        rest[0] as Context
      ).pipe(
        Effect.map((answer) => Response.json(answer)),
        Effect.catchTag("Refusal", ({ body, status }) =>
          Effect.succeed(Response.json(body, { status }))
        )
      )
    );

  return Object.assign(route, {
    url: readUrl,
    verify: (token: string, check: { readonly owner: string }) =>
      Effect.runPromise(
        verifyUpload(
          {
            endpoint: bucket.endpoint,
            meta: (sealed) =>
              parsedWith(options.meta, sealed, () =>
                unverified(
                  "forbidden",
                  "The meta in the upload token no longer matches the meta schema of this route. Upload the file again."
                )
              ),
            scope,
            secret,
            signingKey,
          },
          token,
          check
        ).pipe(
          Effect.catchTag("Unverified", ({ code, detail }) =>
            Effect.fail(new UploadRefusedError(code, detail))
          )
        )
      ),
  });
}
