import { httpUpload, s3Upload } from "puppy/client";
import type { CompletedFile, S3RouteResult } from "puppy/client";

import { avatarRules } from "#shared/rules";

import type { avatars } from "../../server/avatar-uploads";

export const avatar = s3Upload<typeof avatars>({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});

export type SavedAvatar = CompletedFile<
  S3RouteResult<typeof avatars>,
  Readonly<Record<string, never>>
>;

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
  maxSize: "100MB",
  url: "/api/upload",
});
