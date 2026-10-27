import { routeConfig } from "puppy/server";

import { uploadRouter } from "#lib/server/uploads.js";

import type { PageServerLoad } from "./$types.js";

export const load: PageServerLoad = () => ({
  config: routeConfig(uploadRouter).attachments,
});
