import { defineStorage } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { describe, expect, it } from "vitest";

const mountHelp = (mount: string) =>
  `mount "${mount}" must be a URL path that starts with "/" and has no trailing "/", query or fragment, such as "/files".`;

describe("defineStorage", () => {
  it.each(["files", "/files/", "/files?x=1", "/files#top", "/"])(
    "rejects the mount %j with the fix",
    (mount) => {
      expect(() => defineStorage({ ...memoryStorage(), mount })).toThrow(
        mountHelp(mount)
      );
    }
  );

  it("accepts a root-relative mount and returns the same storage", () => {
    const storage = { ...memoryStorage(), mount: "/files/uploads" };

    expect(defineStorage(storage)).toBe(storage);
  });

  it("rejects an empty id", () => {
    expect(() => defineStorage({ ...memoryStorage(), id: "" })).toThrow(
      "puppy storage is not valid"
    );
  });
});
