import type { VerifiedUpload } from "puppy/server";

const avatars = new Map<string, VerifiedUpload>();

export const saveAvatar = (owner: string, object: VerifiedUpload) => {
  avatars.set(owner, object);
};

export const savedAvatar = (owner: string) => avatars.get(owner) ?? null;
