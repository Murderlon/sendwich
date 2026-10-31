import { UploadRefusedError } from "puppy/server";

import { avatars } from "../../avatar-uploads";

export default defineEventHandler(async (event) => {
  const { user } = event.context;

  if (!user) {
    setResponseStatus(event, 401);

    return { message: "Sign in to save an avatar." };
  }

  const token =
    new URLSearchParams(await toWebRequest(event).text()).get("token") ?? "";

  try {
    const { key } = await avatars.verify(token, { owner: user.id });

    process.stdout.write(`saved avatar ${key} for ${user.id}\n`);

    return { key, url: await avatars.url(key) };
  } catch (error) {
    if (error instanceof UploadRefusedError) {
      setResponseStatus(event, error.code === "forbidden" ? 403 : 409);

      return { message: error.message };
    }

    throw error;
  }
});
