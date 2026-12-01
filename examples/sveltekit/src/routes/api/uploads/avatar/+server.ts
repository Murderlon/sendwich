import { avatars } from "#lib/server/avatar-uploads.js";

import type { RequestHandler } from "./$types.js";

export const POST: RequestHandler = ({ locals, request }) =>
  avatars(request, locals);
