export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1Props<Input, Output>;
}

export interface StandardSchemaV1Props<Input = unknown, Output = Input> {
  readonly version: 1;
  readonly vendor: string;
  readonly types?: StandardSchemaV1Types<Input, Output> | undefined;
  readonly validate: (
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- copied verbatim from @standard-schema/spec; validate is the parser for unknown input
    value: unknown,
    options?: StandardSchemaV1Options
  ) => StandardSchemaV1Result<Output> | Promise<StandardSchemaV1Result<Output>>;
}

export interface StandardSchemaV1Types<Input = unknown, Output = Input> {
  readonly input: Input;
  readonly output: Output;
}

export interface StandardSchemaV1Options {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- copied verbatim from @standard-schema/spec, which the equality test pins
  readonly libraryOptions?: Record<string, unknown> | undefined;
}

export type StandardSchemaV1Result<Output> =
  | StandardSchemaV1SuccessResult<Output>
  | StandardSchemaV1FailureResult;

export interface StandardSchemaV1SuccessResult<Output> {
  readonly value: Output;
  readonly issues?: undefined;
}

export interface StandardSchemaV1FailureResult {
  readonly issues: readonly StandardSchemaV1Issue[];
}

export interface StandardSchemaV1Issue {
  readonly message: string;
  readonly path?:
    | readonly (PropertyKey | StandardSchemaV1PathSegment)[]
    | undefined;
}

export interface StandardSchemaV1PathSegment {
  readonly key: PropertyKey;
}
