import { s3Handler } from "puppy/server";

import { avatarRules } from "../../../../lib/rules";
import { bucket, secret } from "../../../../lib/s3";
import { currentUser } from "../../../../lib/session";

const avatarUploads = s3Handler({
  ...avatarRules,
  // @effect-diagnostics-next-line asyncFunction:off -- authorize awaits the app's session lookup
  authorize: async () => {
    const user = await currentUser();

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

// oxlint-disable-next-line typescript/promise-function-async -- the route hands the Promise s3Handler answers with to Next
export const POST = (request: Request) => avatarUploads(request);
