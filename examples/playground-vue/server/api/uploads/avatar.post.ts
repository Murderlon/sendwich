import { s3Handler } from "puppy/server";

import { avatarRules } from "#shared/rules";

import { bucket, secret } from "../../s3";

interface Session {
  readonly user: { readonly id: string } | null;
}

const avatarUploads = s3Handler({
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
  secret,
});

export default defineEventHandler((event) =>
  avatarUploads(toWebRequest(event), {
    user: event.context.user ?? null,
  })
);
