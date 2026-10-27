import { uploadRouter } from "#lib/server/uploads.js";

import type { RequestHandler } from "./$types.js";

// oxlint-disable-next-line typescript/promise-function-async -- SvelteKit awaits the handler's Promise, and the router already returns one
export const fallback: RequestHandler = ({ request }) =>
  uploadRouter.fetch(request, { context: () => null });
