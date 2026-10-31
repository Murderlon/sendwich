import { s3Handler } from "puppy/server";

import { avatarRules } from "#lib/rules.js";
import { bucket, secret } from "#lib/server/s3.js";

import type { RequestHandler } from "./$types.js";

const avatarUploads = s3Handler({
  ...avatarRules,
  authorize: (_batch, locals: App.Locals) => {
    const { user } = locals;

    if (user === null) {
      return { deny: "Sign in to upload an avatar." };
    }

    return {
      key: () => `avatars/${user.id}/${crypto.randomUUID()}`,
      owner: user.id,
    };
  },
  bucket,
  secret,
});

export const POST: RequestHandler = ({ locals, request }) =>
  avatarUploads(request, locals);
