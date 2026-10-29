import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { httpUpload } from "puppy/client";
import { routeConfig } from "puppy/server";
import { renderToString } from "react-dom/server";
import { vi } from "vitest";

import { useDropzone, useUploader } from "../src/index.js";
import { AvatarField } from "./examples.js";
import { testServer } from "./router.js";

describe("server render", () => {
  it.effect("renders the route config's attributes and sends no request", () =>
    Effect.sync(() => {
      const fetch = vi.fn<typeof globalThis.fetch>();

      vi.stubGlobal("fetch", fetch);

      const { avatar } = routeConfig(testServer().router);

      const html = renderToString(<AvatarField config={avatar} />);

      vi.unstubAllGlobals();

      expect(["window" in globalThis, fetch.mock.calls.length]).toStrictEqual([
        false,
        0,
      ]);
      expect(html).toBe(
        '<div data-state="idle" role="button" tabindex="0" class="avatar-drop"><input accept="image/png" required="" style="border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px" tabindex="-1" type="file"/><span>Drop a photo or press Enter</span></div><button type="submit">Save</button>'
      );
    })
  );
});

const photos = httpUpload({
  accept: ["image/*", ".heic"],
  maxFiles: 10,
  url: "https://api.example.com/photos",
});

const cover = httpUpload({
  accept: ["image/png"],
  maxFiles: 1,
  url: "https://api.example.com/cover",
});

const StandaloneDrop = ({ handle }: { readonly handle: typeof photos }) => {
  const uploader = useUploader(handle, { autoUpload: true });
  const { inputProps } = useDropzone(uploader);

  return <input {...inputProps} />;
};

describe("server render of a standalone handle", () => {
  it.effect(
    "renders the declared accept and multiple from the handle's restrictions and sends no request",
    () =>
      Effect.sync(() => {
        const fetch = vi.fn<typeof globalThis.fetch>();

        vi.stubGlobal("fetch", fetch);

        const html = [photos, cover].map((handle) =>
          renderToString(<StandaloneDrop handle={handle} />)
        );

        vi.unstubAllGlobals();

        expect(fetch.mock.calls).toStrictEqual([]);
        expect(html).toStrictEqual([
          '<input accept="image/*,.heic" multiple="" style="border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px" tabindex="-1" type="file"/>',
          '<input accept="image/png" style="border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px" tabindex="-1" type="file"/>',
        ]);
      })
  );
});
