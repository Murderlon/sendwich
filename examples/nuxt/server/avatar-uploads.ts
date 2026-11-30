import { s3Handler } from "sendwich/server";

import { avatarRules } from "#shared/rules";

import { bucket, secret } from "./s3";
import { saveAvatar } from "./saved-avatars";

export interface Session {
  readonly user: { readonly id: string } | null;
}

export const avatars = s3Handler({
  ...avatarRules,
  authorize: (_batch, { user }: Session) => {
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
