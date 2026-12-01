"use server";

import { currentUser } from "../lib/session";
import { createRequest } from "../lib/support";
import type { RequestReply } from "../lib/support";

export const sendRequest = async (form: FormData): Promise<RequestReply> =>
  createRequest(form, await currentUser());
