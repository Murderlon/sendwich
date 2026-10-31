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
      // @effect-diagnostics-next-line cryptoRandomUUID:off -- the example names each avatar with a random id
      key: () => `avatars/${user.id}/${crypto.randomUUID()}`,
    };
  },
  bucket,
  secret,
});

// oxlint-disable-next-line typescript/promise-function-async -- the route hands the Promise s3Handler answers with to SvelteKit
export const POST: RequestHandler = ({ locals, request }) =>
  avatarUploads(request, locals);
