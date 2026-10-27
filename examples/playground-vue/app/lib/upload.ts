import { createClient } from "puppy/client";

import type { UploadRouter } from "../../server/upload";

export const upload = createClient<UploadRouter>();
