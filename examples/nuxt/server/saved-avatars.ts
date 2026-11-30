import type { StoredObject } from "sendwich/server";

const avatars = new Map<string, StoredObject>();

export const saveAvatar = (owner: string, object: StoredObject) => {
  avatars.set(owner, object);
};

export const savedAvatar = (owner: string) => avatars.get(owner) ?? null;
