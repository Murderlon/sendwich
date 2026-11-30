import { currentUser } from "../../../lib/session";
import { saveAttachment } from "../../../lib/support";

export const POST = async (request: Request) =>
  await saveAttachment(request, await currentUser());
