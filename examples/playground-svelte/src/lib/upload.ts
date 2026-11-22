import { httpUpload, s3Upload } from "puppy/client";
import type { CompletedFileOf } from "puppy/client";

import type { avatars } from "#lib/server/avatar-uploads.js";

import { avatarRules } from "./rules.js";

export const avatar = s3Upload<typeof avatars>({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});

export type SavedAvatar = CompletedFileOf<typeof avatar>;

export const attachments = httpUpload<
  unknown,
  { readonly caption?: string },
  { readonly ticketId: string }
>({
  accept: ["application/pdf", "image/*"],
  fields: ({ input, meta }) => ({
    caption: meta.caption ?? "",
    ticketId: input.ticketId,
  }),
  maxFiles: 10,
  maxSize: "300MB",
  url: "/api/upload",
});
