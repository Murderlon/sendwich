export const errorPolicy = {
  network: { retryable: true, status: 0 },
  timeout: { retryable: true, status: 408 },
  too_large: { retryable: false, status: 413 },
  invalid_type: { retryable: false, status: 415 },
  forbidden: { retryable: false, status: 403 },
  bad_input: { retryable: false, status: 400 },
  transform: { retryable: false, status: 0 },
  expired: { retryable: false, status: 401 },
  server: { retryable: true, status: 500 },
} as const;
export type ErrorCode = keyof typeof errorPolicy;
export type ServerErrorCode = Exclude<ErrorCode, "network" | "transform">;
export type DefaultErrorData = { readonly message: string };
export type ErrorHint = "BODY_SIZE_LIMIT" | "PLATFORM_LIMIT";
export type WireError<Data> = {
  readonly code: ServerErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly data: Data;
  readonly hint?: ErrorHint;
};
