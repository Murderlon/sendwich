import { s3Handler } from "sendwich/server";

import { avatarRules } from "./rules";
import { bucket, secret } from "./s3";
import { saveAvatar } from "./saved-avatars";
import { currentUser } from "./session";

export const avatars = s3Handler({
  ...avatarRules,
  authorize: async () => {
    const user = await currentUser();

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
