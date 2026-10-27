import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";

import { Attachments, config } from "./fixtures.js";

const hidden =
  "border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px;";

const rendered = (props: { readonly config?: typeof config }) => {
  const requests: string[] = [];

  vi.stubGlobal("fetch", (request: Request | string) => {
    requests.push(request instanceof Request ? request.url : request);
  });

  return Effect.promise(
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk only hands Vue's Promise to Effect
    () =>
      renderToString(createSSRApp(Attachments, { ...props, ticketId: "T-1" }))
  ).pipe(Effect.map((html) => ({ html, requests })));
};

describe("server rendering", () => {
  it.effect(
    "renders the config's input attributes with no request and no browser global",
    () =>
      Effect.gen(function* renderWithConfig() {
        const { html, requests } = yield* rendered({ config });

        expect([
          "document" in globalThis,
          "window" in globalThis,
        ]).toStrictEqual([false, false]);
        expect(requests).toStrictEqual([]);
        expect(html).toBe(
          `<!--[--><div data-state="idle"><input accept="application/pdf,image/png" multiple style="${hidden}" tabindex="-1" type="file"> Drop files or <button type="button">browse</button></div><ul><!--[--><!--]--></ul><!--[--><!--]--><!--[--><!--]--><button>Upload</button><!--]-->`
        );
      })
  );

  it.effect("renders an open input while the config is not loaded", () =>
    Effect.gen(function* renderWithoutConfig() {
      const { html, requests } = yield* rendered({});

      expect(requests).toStrictEqual([]);
      expect(html).toContain(
        `<input accept multiple style="${hidden}" tabindex="-1" type="file">`
      );
    })
  );
});
