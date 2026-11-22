import type { SavedAvatar } from "../../app/lib/upload";
import { avatars } from "../avatar-uploads";
import { savedAvatar } from "../saved-avatars";

export default defineEventHandler(
  async (event): Promise<SavedAvatar | null> => {
    const user = event.context.user ?? null;
    const object = user === null ? null : savedAvatar(user.id);

    if (object === null) {
      return null;
    }

    const url = await avatars.url(object.key);

    return {
      id: object.key,
      meta: {},
      name: "Current avatar",
      preview: url,
      relativePath: null,
      result: { key: object.key, url },
      size: object.size,
      status: "complete",
      type: object.type,
    };
  }
);
