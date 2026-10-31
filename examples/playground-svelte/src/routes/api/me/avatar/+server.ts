import { UploadRefusedError } from "puppy/server";

import { avatars } from "#lib/server/avatar-uploads.js";

import type { RequestHandler } from "./$types.js";

export const POST: RequestHandler = async ({ locals, request }) => {
  const { user } = locals;

  if (user === null) {
    return Response.json(
      { message: "Sign in to save an avatar." },
      { status: 401 }
    );
  }

  const token = new URLSearchParams(await request.text()).get("token") ?? "";

  try {
    const { key } = await avatars.verify(token, { owner: user.id });

    process.stdout.write(`saved avatar ${key} for ${user.id}\n`);

    return Response.json({ key, url: await avatars.url(key) });
  } catch (error) {
    if (error instanceof UploadRefusedError) {
      return Response.json(
        { message: error.message },
        { status: error.code === "forbidden" ? 403 : 409 }
      );
    }

    throw error;
  }
};
