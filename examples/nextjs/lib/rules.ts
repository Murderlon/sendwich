export const avatarRules = {
  accept: ["image/png", "image/jpeg", "image/webp"],
  maxFiles: 1,
  maxSize: "4MB",
} as const;

export const attachmentRules = {
  accept: ["application/pdf", "image/*"],
  maxFiles: 10,
  maxSize: 25_000_000,
} as const;
