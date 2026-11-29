import * as Arr from "effect/Array";
import { pipe } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import { objectKey } from "#protocol";
import type {
  Json,
  RefusalBody,
  RefusalCode,
  RefusalIssue,
} from "#protocol/types";

import { isNonEmptyString, isStringRecord } from "./checks.js";
import type { SignedRequest } from "./s3-authority.js";
import type { S3SignedRequest } from "./types.js";

interface Granted {
  readonly grant: string;
  readonly key: string;
  readonly partSize: number;
}

const isGranted = (file: unknown): file is Granted =>
  Predicate.hasProperty(file, "grant") &&
  isNonEmptyString(file.grant) &&
  Predicate.hasProperty(file, "key") &&
  Predicate.isString(file.key) &&
  Result.isSuccess(objectKey(file.key)) &&
  Predicate.hasProperty(file, "partSize") &&
  Predicate.isNumber(file.partSize) &&
  Number.isSafeInteger(file.partSize) &&
  file.partSize >= 1;

export const startResponse = (json: Json) => {
  if (!Predicate.isObject(json)) {
    return Option.none();
  }

  const { complete, files } = json;

  return Predicate.isBoolean(complete) &&
    Arr.isArray(files) &&
    files.every(isGranted) &&
    Arr.isReadonlyArrayNonEmpty(files)
    ? Option.some({
        complete,
        files: pipe(
          files,
          Arr.map(({ grant, key, partSize }) => ({ grant, key, partSize }))
        ),
      })
    : Option.none();
};

export const openResponse = (json: Json) => {
  if (!Predicate.isObject(json)) {
    return Option.none();
  }

  const { grant, uploadId } = json;

  return isNonEmptyString(grant) && isNonEmptyString(uploadId)
    ? Option.some({ grant, uploadId })
    : Option.none();
};

export const signedRequestOf = (
  signed: Json | S3SignedRequest
): Option.Option<SignedRequest> => {
  if (!Predicate.isObject(signed)) {
    return Option.none();
  }

  const { headers, url } = signed;

  if (
    !Predicate.isString(url) ||
    !(headers === undefined || isStringRecord(headers))
  ) {
    return Option.none();
  }

  return Option.map(
    Result.getSuccess(Result.try(() => new URL(url))),
    (absolute) =>
      headers === undefined ? { url: absolute } : { headers, url: absolute }
  );
};

export const completeResponse = (json: Json) =>
  Predicate.isObject(json) ? Option.some({ data: json.data }) : Option.none();

const refusalCodes: readonly RefusalCode[] = [
  "bad_input",
  "forbidden",
  "invalid_type",
  "not_stored",
  "too_large",
];

const isPathSegment = (segment: unknown): segment is string | number =>
  Predicate.isString(segment) || Predicate.isNumber(segment);

const isRefusalIssue = (issue: unknown): issue is RefusalIssue =>
  Predicate.hasProperty(issue, "file") &&
  (issue.file === null || Predicate.isString(issue.file)) &&
  Predicate.hasProperty(issue, "message") &&
  Predicate.isString(issue.message) &&
  Predicate.hasProperty(issue, "path") &&
  Arr.isArray(issue.path) &&
  issue.path.every(isPathSegment);

export const refusalBody = (json: Json): Option.Option<RefusalBody> => {
  if (!Predicate.isObject(json)) {
    return Option.none();
  }

  const { code, detail, issues, message } = json;
  const known = refusalCodes.find((candidate) => candidate === code);

  if (
    known === undefined ||
    !Predicate.isString(detail) ||
    !Predicate.isString(message)
  ) {
    return Option.none();
  }

  if (issues === undefined) {
    return Option.some({ code: known, detail, message });
  }

  return Arr.isArray(issues) && issues.every(isRefusalIssue)
    ? Option.some({
        code: known,
        detail,
        issues: issues.map(({ file, message: said, path }) => ({
          file,
          message: said,
          path,
        })),
        message,
      })
    : Option.none();
};
