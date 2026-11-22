import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";

import { Attachments } from "./fixtures.js";

const hidden =
  "border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px;";

describe("server rendering", () => {
  it.effect(
    "renders the handle's input attributes with no request and no browser global",
    () =>
      Effect.gen(function* renderAttachments() {
        const requests: string[] = [];

        vi.stubGlobal("fetch", (request: Request | string) => {
          requests.push(request instanceof Request ? request.url : request);
        });

        const html = yield* Effect.promise(() =>
          renderToString(createSSRApp(Attachments, { ticketId: "T-1" }))
        );

        expect([
          "document" in globalThis,
          "window" in globalThis,
        ]).toStrictEqual([false, false]);
        expect(requests).toStrictEqual([]);
        expect(html).toBe(
          `<!--[--><div data-state="idle"><input accept="application/pdf,image/png" multiple style="${hidden}" tabindex="-1" type="file"> Drop files or <button type="button">browse</button></div><ul><!--[--><!--]--></ul><!--[--><!--]--><button>Upload</button><!--]-->`
        );
      })
  );

  it.effect("renders a saved file the files option seeds", () =>
    Effect.gen(function* renderSaved() {
      const saved = {
        id: "invoice-1",
        meta: { caption: "March" },
        name: "invoice.pdf",
        preview: null,
        relativePath: null,
        result: { id: "invoice-1" },
        size: 4096,
        status: "complete" as const,
        type: "application/pdf",
      };

      const html = yield* Effect.promise(() =>
        renderToString(
          createSSRApp(Attachments, { saved: [saved], ticketId: "T-1" })
        )
      );

      expect(html).toContain(
        '<ul><!--[--><li data-state="complete"><!----> invoice.pdf <input value="March"><!----><!----><button>Remove</button></li><!--]--></ul>'
      );
    })
  );
});
