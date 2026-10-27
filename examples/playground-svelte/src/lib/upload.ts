import { createClient } from "puppy/client";

import type { UploadRouter } from "./server/uploads.js";

export const upload = createClient<UploadRouter>();
