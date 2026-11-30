import { createRequest } from "../support";
import type { RequestReply } from "../support";

export default defineEventHandler(async (event): Promise<RequestReply> => {
  const user = event.context.user ?? null;

  const reply =
    user === null
      ? { message: "Sign in to send a support request." }
      : createRequest(await readFormData(event));

  if ("message" in reply) {
    setResponseStatus(event, 400);
  }

  return reply;
});
