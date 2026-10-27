import { createClient } from "puppy/client";

import type { UploadRouter } from "../server/uploads";

export const upload = createClient<UploadRouter>();
