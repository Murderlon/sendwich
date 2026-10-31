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
      // @effect-diagnostics-next-line cryptoRandomUUID:off -- the example names each avatar with a random id
      key: () => `avatars/${user.id}/${crypto.randomUUID()}`,
    };
  },
  bucket,
  secret,
});

export default defineEventHandler(
  // oxlint-disable-next-line typescript/promise-function-async -- the route hands the Promise s3Handler answers with to Nuxt
  (event) =>
    avatarUploads(toWebRequest(event), {
      user: event.context.user ?? null,
    })
);
