import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type {
  CompleteRequest,
  FileClaim,
  OpenRequest,
  RefusalBody,
  Restrictions,
  RouteTypes,
  SignRequest,
  Size,
  StartRequest,
} from "#protocol";
import {
  acceptList,
  completeRequest,
  contentTypeOf,
  mediaTypeOf,
  objectKey,
  objectUrl,
  openRequest,
  partSizeOf,
  partsOf,
  presign,
  requestOf,
  requestType,
  restrictionsOf,
  signRequest,
  sizeBytes,
  startRequest,
} from "#protocol";

import type { Grant } from "./grant.js";
import { GrantRefused, openGrant, sealGrant } from "./grant.js";
import { createUpload } from "./s3.js";
import type {
  StandardSchemaV1,
  StandardSchemaV1Issue,
} from "./standard-schema.js";
import { UploadRefusedError } from "./upload-refused.js";
import type { VerifiedUpload } from "./verify.js";
import { storedUpload, verifyUpload } from "./verify.js";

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

export interface Uploaded<Meta = undefined> {
  readonly object: VerifiedUpload;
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
  SentMeta = Meta,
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
  Meta = undefined,
> extends RouteTypes<Input, Data, Meta> {
  (request: Request, ...context: ContextArgument<Context>): Promise<Response>;
  readonly verify: (
    token: string,
    check: { readonly owner: string }
  ) => Promise<VerifiedUpload>;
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
    accept: Schema.optionalKey(acceptList),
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
    maxSize: Schema.optionalKey(sizeBytes),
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
          `it has ${new TextEncoder().encode(secret).length} bytes, and puppy needs at least ${minimumSecretBytes}. Generate one with \`openssl rand -base64 32\` and pass it from an environment variable such as PUPPY_SECRET.`
      )
    ),
  })
);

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

const decodeKey = Schema.decodeUnknownResult(objectKey);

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

const refuse = (status: number, code: RefusalBody["code"], message: string) =>
  new Refusal({ body: { code, message }, status });

const badBody = (detail: string) =>
  refuse(
    400,
    "bad_input",
    `puppy/server could not read this request: ${detail}. Point the endpoint option of s3Upload at this route, and send uploads to it only through s3Upload.`
  );

const misuse = (message: string) =>
  Effect.die(new TypeError(`puppy s3Handler: ${message}`));

const pathOf = (path: StandardSchemaV1Issue["path"]) =>
  (path ?? [])
    .map((segment) =>
      String(Predicate.isObject(segment) ? segment.key : segment)
    )
    .join(".");

const issuesText = (issues: readonly StandardSchemaV1Issue[]) =>
  issues
    .map(({ message, path }) => {
      const at = pathOf(path);

      return at === "" ? message : `${at}: ${message}`;
    })
    .join("; ");

type Claim = StartRequest["files"][number];

const labelOf = (file: Pick<Claim, "name" | "relativePath">) =>
  file.relativePath ?? file.name;

const jsonBytes = (value: Schema.Json | undefined) =>
  value === undefined
    ? 0
    : new TextEncoder().encode(JSON.stringify(value)).length;

const distinctKeys = (
  files: readonly ClaimedFile<unknown>[],
  keys: readonly string[]
): Result.Result<void, Refusal> => {
  const named = new Map<string, ClaimedFile<unknown>>();

  for (const [file, key] of Arr.zip(files, keys)) {
    const first = named.get(key);

    if (first !== undefined) {
      return Result.fail(
        refuse(
          400,
          "bad_input",
          `${labelOf(first)} and ${labelOf(file)} would both upload to the key "${key}", so one would overwrite the other. Return a key from authorize that includes the file's relativePath or a random id, so each file in a batch gets its own key.`
        )
      );
    }

    named.set(key, file);
  }

  return Result.void;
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
          : refuse(
              400,
              "too_large",
              `${file.name} is ${file.size} bytes, over the limit of ${checked.failure.maxSize} bytes. Upload a smaller file.`
            )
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

export const s3Handler = <
  Input = undefined,
  Context = undefined,
  Data = never,
  Sent = Input,
  Meta = undefined,
  SentMeta = Meta,
>(
  options: S3HandlerOptions<Input, Context, Data, Sent, Meta, SentMeta>
): S3Handler<Context, Sent, Data, SentMeta> => {
  const parsed = decodeOptions(options).pipe(
    Result.getOrThrowWith(
      (issue) =>
        new TypeError(`puppy s3Handler options are not valid: ${issue.message}`)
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

  const inputOf = (message: StartRequest): Effect.Effect<Input, Refusal> => {
    const schema = options.input;

    if (schema === undefined) {
      // SAFETY: without an input schema, Input defaults to undefined and authorize receives no input.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Input is undefined when no schema is passed
      return Effect.succeed(undefined as Input);
    }

    return Effect.promise(() =>
      Promise.resolve(schema["~standard"].validate(message.input))
    ).pipe(
      Effect.flatMap((result) =>
        result.issues === undefined
          ? Effect.succeed(result.value)
          : Effect.fail(
              refuse(
                400,
                "bad_input",
                `The upload input is not valid: ${issuesText(result.issues)}. Pass input that matches the input schema of this route.`
              )
            )
      )
    );
  };

  const metaOf = (
    sent: Schema.Json | undefined,
    refusal: (issues: readonly StandardSchemaV1Issue[]) => Refusal
  ): Effect.Effect<Meta, Refusal> => {
    const schema = options.meta;

    if (schema === undefined) {
      // SAFETY: without a meta schema, Meta defaults to undefined and the route drops the meta the browser sent.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Meta is undefined when no schema is passed
      return Effect.succeed(undefined as Meta);
    }

    return Effect.promise(() =>
      Promise.resolve(schema["~standard"].validate(structuredClone(sent)))
    ).pipe(
      Effect.flatMap((result) =>
        result.issues === undefined
          ? Effect.succeed(result.value)
          : Effect.fail(refusal(result.issues))
      )
    );
  };

  const claimedOf = Effect.fnUntraced(function* claimedOf({
    meta,
    ...file
  }: Claim) {
    const label = labelOf(file);
    const bytes = jsonBytes(meta);

    if (options.meta !== undefined && bytes > maxMetaBytes) {
      return yield* refuse(
        400,
        "bad_input",
        `The meta of ${label} is ${bytes} bytes of JSON, and this route takes at most ${maxMetaBytes}. Keep large values out of meta, and send an id the backend can look up instead.`
      );
    }

    const parsedMeta = yield* metaOf(meta, (issues) =>
      refuse(
        400,
        "bad_input",
        `The meta of ${label} is not valid: ${issuesText(issues)}. Set meta that matches the meta schema of this route.`
      )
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
      ...(options.meta !== undefined &&
        file.meta !== undefined && { meta: file.meta }),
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
    const files = message.files.map((file): Claim => ({
      ...file,
      type: Option.getOrElse(mediaTypeOf(file.type), () => ""),
    }));

    yield* Effect.fromResult(checkFiles(restrictions, files));

    const input = yield* inputOf(message);
    const claimed = yield* Effect.all(files.map(claimedOf));

    const answer = yield* Effect.promise(() =>
      Promise.resolve(
        options.authorize({ files: claimed, input, request }, context)
      )
    );

    const authorization = decodeAuthorization(answer);

    if (Result.isFailure(authorization)) {
      return yield* misuse(
        "authorize must return { owner, key }, with the id of the user who uploads as owner and a function that names each file's object as key, or { deny } with the message to show."
      );
    }

    if ("deny" in authorization.success) {
      return yield* refuse(403, "forbidden", authorization.success.deny);
    }

    const { key, owner } = authorization.success;
    const keys = yield* Effect.all(claimed.map((file) => keyFor(key, file)));

    yield* Effect.fromResult(distinctKeys(claimed, keys));

    const now = yield* Clock.currentTimeMillis;

    const granted = yield* Effect.all(
      Arr.zipWith(files, keys, (file, named) =>
        grantFile(file, named, owner, now)
      )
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

    const meta = yield* metaOf(grant.meta, () =>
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
    const body: unknown = yield* Effect.tryPromise({
      catch: () => badBody("the body is not JSON"),
      try: () => request.json(),
    });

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
          { endpoint: bucket.endpoint, scope, secret, signingKey },
          token,
          check
        ).pipe(
          Effect.catchTag("Unverified", ({ code, message }) =>
            Effect.fail(new UploadRefusedError(code, message))
          )
        )
      ),
  });
};
