import { saveAttachment } from "#lib/server/support.js";

import type { RequestHandler } from "./$types.js";

export const POST: RequestHandler = ({ locals, request }) =>
  saveAttachment(request, locals.user);
