import { httpUpload, s3Upload } from "sendwich/client";
import type { SavedFileOf } from "sendwich/client";

import { attachmentRules, avatarRules } from "#shared/rules";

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
  ...attachmentRules,
  fields: ({ meta }) => ({ caption: meta.caption ?? "" }),
  url: "/api/attachments",
});
