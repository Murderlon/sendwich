import { s3Handler } from "puppy/server";

import { avatarRules } from "../../../../lib/rules";
import { bucket, secret } from "../../../../lib/s3";
import { currentUser } from "../../../../lib/session";

const avatarUploads = s3Handler({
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
  secret,
});

export const POST = (request: Request) => avatarUploads(request);
