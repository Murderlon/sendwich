import { s3Handler } from "sendwich/server";
import type { StoredObject } from "sendwich/server";

import { avatarRules } from "#lib/rules.js";
import { bucket, secret } from "#lib/server/s3.js";
import type { SavedAvatar } from "#lib/upload.js";

const saved = new Map<string, StoredObject>();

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
  onUploaded: async ({ object, owner }) => {
    const previous = saved.get(owner);
    process.stdout.write(`saved avatar ${object.key} for ${owner}\n`);
    saved.set(owner, object);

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
  user: App.Locals["user"]
): Promise<SavedAvatar | null> => {
  const object = user === null ? undefined : saved.get(user.id);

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
