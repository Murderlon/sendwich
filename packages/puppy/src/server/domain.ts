import * as Schema from "effect/Schema";

const reservedPrefix = ".puppy/";

const keyProblem = (key: string): string | true => {
  if (key.length === 0) {
    return 'The key is empty. Return a relative path such as "avatars/42.png".';
  }

  if (key.startsWith("/")) {
    return `The key "${key}" starts with "/". Return a relative path.`;
  }

  if (/[\\\p{Cc}]/u.test(key)) {
    return `The key "${key}" holds a backslash or a control character. Use "/" between segments and printable characters only.`;
  }

  const segments = key.split("/");

  if (segments.includes("")) {
    return `The key "${key}" holds an empty segment. Return a path without repeated or trailing "/".`;
  }

  if (segments.some((segment) => segment === ".." || segment === ".")) {
    return `The key "${key}" holds a "." or ".." segment. Return a path that stays inside the storage.`;
  }

  if (key.startsWith(reservedPrefix)) {
    return `The key "${key}" is under "${reservedPrefix}", which puppy reserves for receipts. Choose another prefix.`;
  }

  return true;
};

export const storageKey = Schema.String.check(
  Schema.makeFilter(keyProblem)
).pipe(Schema.brand("StorageKey"));

export type StorageKey = typeof storageKey.Type;
