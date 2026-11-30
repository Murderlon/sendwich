"use server";

import { currentUser } from "../lib/session";
import { createRequest } from "../lib/support";
import type { RequestReply } from "../lib/support";

export const sendRequest = async (form: FormData): Promise<RequestReply> => {
  const user = await currentUser();

  return user === null
    ? { message: "Sign in to send a support request." }
    : createRequest(form);
};
