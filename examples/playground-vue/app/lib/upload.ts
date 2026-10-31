import { httpUpload, s3Upload } from "puppy/client";

import { avatarRules } from "#shared/rules";

export const avatar = s3Upload({
  ...avatarRules,
  endpoint: "/api/uploads/avatar",
});

export type SavedAvatar =
  | { readonly key: string; readonly url: string; readonly message?: never }
  | { readonly message: string; readonly key?: never; readonly url?: never };

const isSavedAvatar = (body: unknown): body is SavedAvatar =>
  body instanceof Object &&
  (("key" in body && "url" in body) || "message" in body);

export const saveAvatar = async (token: string): Promise<SavedAvatar> => {
  const response = await fetch("/api/me/avatar", {
    body: new URLSearchParams({ token }),
    method: "POST",
  });

  const body: unknown = await response.json();

  return isSavedAvatar(body)
    ? body
    : { message: `The save route answered ${response.status}.` };
};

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
