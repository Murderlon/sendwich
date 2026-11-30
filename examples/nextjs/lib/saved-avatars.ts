import type { StoredObject } from "sendwich/server";

declare global {
  var puppySavedAvatars: Map<string, StoredObject> | undefined;
}

const avatars = globalThis.puppySavedAvatars ?? new Map<string, StoredObject>();

globalThis.puppySavedAvatars = avatars;

export const saveAvatar = (owner: string, object: StoredObject) => {
  avatars.set(owner, object);
};

export const savedAvatar = (owner: string) => avatars.get(owner) ?? null;
