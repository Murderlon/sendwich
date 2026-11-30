import { s3Handler } from "sendwich/server";

import { avatarRules } from "#lib/rules.js";
import { bucket, secret } from "#lib/server/s3.js";
import { saveAvatar } from "#lib/server/saved-avatars.js";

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
    saveAvatar(owner, object);

    return { key: object.key, url: await url(object.key) };
  },
  secret,
});
