import { s3Handler } from "puppy/server";

import { avatarRules } from "#lib/rules.js";
import { bucket, secret } from "#lib/server/s3.js";

export const avatars = s3Handler({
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
  name: "avatars",
  onUploaded: async ({ object, owner, url }) => {
    process.stdout.write(`saved avatar ${object.key} for ${owner}\n`);

    return { key: object.key, url: await url(object.key) };
  },
  secret,
});
