import { toNextHandler } from "puppy/next";

import { uploadRouter } from "../../../server/uploads";

export const { GET, OPTIONS, POST, PUT } = toNextHandler(uploadRouter, {
  context: () => ({}),
});
