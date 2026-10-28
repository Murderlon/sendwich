import { toNextHandler } from "puppy/next";

import { uploadRouter } from "../../../server/uploads";

export const { GET } = toNextHandler(uploadRouter, { context: () => ({}) });
