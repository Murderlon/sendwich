import { toNextFileHandler } from "puppy/next";
import { publicAccess } from "puppy/server";

import { uploadRouter } from "../../../server/uploads";

export const GET = toNextFileHandler(uploadRouter, {
  authorize: { avatar: publicAccess },
  context: () => ({}),
});
