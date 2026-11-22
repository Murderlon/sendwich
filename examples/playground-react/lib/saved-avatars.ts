import type { VerifiedUpload } from "puppy/server";

declare global {
  var puppySavedAvatars: Map<string, VerifiedUpload> | undefined;
}

const avatars =
  globalThis.puppySavedAvatars ?? new Map<string, VerifiedUpload>();

globalThis.puppySavedAvatars = avatars;

export const saveAvatar = (owner: string, object: VerifiedUpload) => {
  avatars.set(owner, object);
};

export const savedAvatar = (owner: string) => avatars.get(owner) ?? null;
