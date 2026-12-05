import { s3Handler } from "sendwich/server";

import { db } from "./db";
import { avatarRules } from "./rules";
import { bucket, secret } from "./s3";
import { currentUser } from "./session";
import type { User } from "./session";
import type { SavedAvatar } from "./upload";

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
  onUploaded: async ({ object, owner }) => {
    const previous = db.avatars.get(owner);
    process.stdout.write(`saved avatar ${object.key} for ${owner}\n`);
    db.avatars.set(owner, object);

    if (previous !== undefined && previous.key !== object.key) {
      try {
        await bucket.remove(previous.key);
      } catch (error) {
        process.stderr.write(
          `saved avatar ${object.key}, and left ${previous.key} in the bucket: ${String(error)}\n`
        );
      }
    }

    return { key: object.key, url: await bucket.url(object.key) };
  },
  secret,
});

export const savedAvatar = async (
  user: User | null
): Promise<SavedAvatar | null> => {
  const object = user === null ? undefined : db.avatars.get(user.id);

  if (object === undefined) {
    return null;
  }

  const url = await bucket.url(object.key);

  return {
    id: object.key,
    name: "Profile photo",
    preview: url,
    result: { key: object.key, url },
    size: object.size,
    type: object.type,
  };
};
