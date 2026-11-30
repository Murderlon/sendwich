import { fail } from "@sveltejs/kit";

import { savedAvatar } from "#lib/server/avatar-uploads.js";
import { createRequest } from "#lib/server/support.js";

import type { Actions, PageServerLoad } from "./$types.js";

export const load: PageServerLoad = async ({ locals }) => ({
  avatar: await savedAvatar(locals.user),
  user: locals.user,
});

export const actions = {
  default: async ({ locals, request }) => {
    const reply =
      locals.user === null
        ? { message: "Sign in to send a support request." }
        : createRequest(await request.formData());

    return "message" in reply ? fail(400, reply) : reply;
  },
} satisfies Actions;
