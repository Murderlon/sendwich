import { createPuppy } from "puppy/server";
import { memoryStorage } from "puppy/storage/memory";
import { describe, expect, it } from "vitest";

import { secret } from "./fixtures.js";

const mountHelp = (mount: string) =>
  `mount "${mount}" must be a URL path that starts with "/" and has no trailing "/", query or fragment, such as "/files".`;

describe("createPuppy's storage check", () => {
  it.each(["files", "/files/", "/files?x=1", "/files#top", "/"])(
    "rejects the mount %j with the fix",
    (mount) => {
      expect(() =>
        createPuppy({ secret, storage: { ...memoryStorage(), mount } })
      ).toThrow(mountHelp(mount));
    }
  );

  it("serves files under a root-relative mount", () => {
    const p = createPuppy({
      secret,
      storage: memoryStorage({ publicUrl: "/files/uploads" }),
    });

    expect(() =>
      p.router({
        avatar: p.route({
          accept: ["image/png"],
          authorize: () => ({}),
          read: "public",
        }),
      })
    ).not.toThrow();
  });

  it("checks a route's own storage in p.route", () => {
    const p = createPuppy({ secret, storage: memoryStorage() });

    expect(() =>
      p.route({
        accept: ["image/png"],
        authorize: () => ({}),
        storage: { ...memoryStorage(), mount: "files" },
      })
    ).toThrow(mountHelp("files"));
  });
});
