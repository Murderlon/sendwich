import { saveAttachment } from "#lib/server/support.js";

import type { RequestHandler } from "./$types.js";

export const POST: RequestHandler = ({ request }) => saveAttachment(request);
