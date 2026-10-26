import * as Record from "effect/Record";

interface ErrorPolicy {
  readonly status: number | null;
  readonly retryable: boolean;
  readonly carries: "data" | "hint" | "none";
}

export const errorPolicy = {
  bad_input: { carries: "data", retryable: false, status: 400 },
  expired: { carries: "none", retryable: false, status: 401 },
  forbidden: { carries: "data", retryable: false, status: 403 },
  invalid_type: { carries: "hint", retryable: false, status: 415 },
  network: { carries: "none", retryable: true, status: null },
  server: { carries: "none", retryable: true, status: 500 },
  timeout: { carries: "none", retryable: true, status: 408 },
  too_large: { carries: "hint", retryable: false, status: 413 },
  transform: { carries: "none", retryable: false, status: null },
} as const satisfies Readonly<Record<string, ErrorPolicy>>;

type Policies = typeof errorPolicy;

export type ErrorCode = keyof Policies;

type CodeWhere<Rule> = {
  [C in ErrorCode]: Policies[C] extends Rule ? C : never;
}[ErrorCode];

export type ServerErrorCode = Exclude<ErrorCode, CodeWhere<{ status: null }>>;

export type DataErrorCode = CodeWhere<{ carries: "data" }>;

export type HintErrorCode = CodeWhere<{ carries: "hint" }>;

export type PlainErrorCode = Exclude<
  ServerErrorCode,
  DataErrorCode | HintErrorCode
>;

export const errorHints = ["BODY_SIZE_LIMIT", "PLATFORM_LIMIT"] as const;

export type ErrorHint = (typeof errorHints)[number];

export interface DefaultErrorData {
  readonly message: string;
}

const serverCodes = Record.keys(errorPolicy).filter(
  (code): code is ServerErrorCode => errorPolicy[code].status !== null
);

export const dataErrorCodes = serverCodes.filter(
  (code): code is DataErrorCode => errorPolicy[code].carries === "data"
);

export const hintErrorCodes = serverCodes.filter(
  (code): code is HintErrorCode => errorPolicy[code].carries === "hint"
);

export const plainErrorCodes = serverCodes.filter(
  (code): code is PlainErrorCode => errorPolicy[code].carries === "none"
);
