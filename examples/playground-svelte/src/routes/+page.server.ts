import { avatars } from "#lib/server/avatar-uploads.js";
import { savedAvatar } from "#lib/server/saved-avatars.js";
import type { SavedAvatar } from "#lib/upload.js";

import type { PageServerLoad } from "./$types.js";

export const load: PageServerLoad = async ({ locals }) => {
  const object = locals.user === null ? null : savedAvatar(locals.user.id);

  if (object === null) {
    return { avatar: null };
  }

  const url = await avatars.url(object.key);

  const avatar: SavedAvatar = {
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

  return { avatar };
};
