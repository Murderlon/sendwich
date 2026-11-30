import { httpUpload, s3Upload } from "sendwich/client";
import type { SavedFileOf } from "sendwich/client";

import { avatarRules } from "#shared/rules";

import type { avatars } from "../../server/avatar-uploads";

export const avatar = s3Upload<typeof avatars>({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});

export type SavedAvatar = SavedFileOf<typeof avatar>;

export const attachments = httpUpload<
  { readonly id: string; readonly name: string; readonly size: number },
  { readonly caption?: string }
>({
  accept: ["application/pdf", "image/*"],
  fields: ({ meta }) => ({ caption: meta.caption ?? "" }),
  maxFiles: 10,
  maxSize: "25MB",
  url: "/api/attachments",
});
