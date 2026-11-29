import type * as Schema from "effect/Schema";

import type { ErrorFacts } from "./failure.js";

export const credentialsHint =
  "Check that the headers option sends the credentials the endpoint expects.";

export interface RefusalWords {
  readonly said: (sentence: string) => string;
  readonly retried: (status: number) => boolean;
  readonly badInput: string;
  readonly forbidden: string | undefined;
  readonly timeout: string | undefined;
  readonly tooLarge: string;
  readonly refused: string;
}

const hinted = (sentence: string, hint: string | undefined) =>
  hint === undefined ? sentence : `${sentence} ${hint}`;

export const refusalOf = (
  status: number,
  data: Schema.Json,
  words: RefusalWords
): ErrorFacts => {
  const { said } = words;

  switch (status) {
    case 400:
    case 422: {
      return {
        code: "bad_input",
        data,
        detail: said(
          `refused the upload as bad input (status ${status}). ${words.badInput}`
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
          hinted(`refused the upload (status ${status}).`, words.forbidden)
        ),
        retryable: false,
      };
    }

    case 408: {
      return {
        code: "timeout",
        detail: said(
          hinted(
            "timed out waiting for the upload (status 408).",
            words.timeout
          )
        ),
        retryable: true,
      };
    }

    case 413: {
      return {
        code: "too_large",
        detail: said(
          `refused the file as too large (status 413). ${words.tooLarge}`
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
      const retryable = words.retried(status) || status >= 500;

      return {
        code: "server",
        detail: said(
          retryable
            ? `answered ${status}. Try again later.`
            : `answered ${status}. ${words.refused}`
        ),
        retryable,
      };
    }
  }
};
