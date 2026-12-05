import { s3Handler } from "sendwich/server";
import type { StoredObject } from "sendwich/server";

import { avatarRules } from "../src/rules.ts";
import type { SavedAvatar } from "../src/upload.ts";
import { bucket, secret } from "./s3.ts";

export interface Session {
  readonly user: { readonly id: string } | null;
}

const saved = new Map<string, StoredObject>();

const applied = new Set<string>();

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
  onUploaded: async ({ object, owner }) => {
    if (!applied.has(object.key)) {
      const previous = saved.get(owner);
      process.stdout.write(`saved avatar ${object.key} for ${owner}\n`);
      applied.add(object.key);
      saved.set(owner, object);

      if (previous !== undefined) {
        try {
          await bucket.remove(previous.key);
        } catch (error) {
          process.stderr.write(
            `saved avatar ${object.key}, and left ${previous.key} in the bucket: ${String(error)}\n`
          );
        }
      }
    }

    const { key } = saved.get(owner) ?? object;

    return { key, url: await bucket.url(key) };
  },
  secret,
});

export const savedAvatar = async (
  user: Session["user"]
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
