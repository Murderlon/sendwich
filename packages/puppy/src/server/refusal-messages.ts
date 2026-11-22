import type { RefusalBody } from "#protocol";

export const refusalMessages: Readonly<Record<RefusalBody["code"], string>> = {
  bad_input: "The upload was refused. Check the file and try again.",
  forbidden: "The upload was not allowed. Try again.",
  invalid_type: "This type of file is not accepted.",
  not_stored: "The upload did not finish. Try again.",
  too_large: "This file is too large to upload.",
};
