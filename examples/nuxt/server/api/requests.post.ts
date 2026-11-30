import { createRequest } from "../support";
import type { RequestReply } from "../support";

export default defineEventHandler(async (event): Promise<RequestReply> => {
  const reply = createRequest(
    await readFormData(event),
    event.context.user ?? null
  );

  if ("message" in reply) {
    setResponseStatus(event, 400);
  }

  return reply;
});
