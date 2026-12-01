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
    const reply = createRequest(await request.formData(), locals.user);

    return "message" in reply ? fail(400, reply) : reply;
  },
} satisfies Actions;
