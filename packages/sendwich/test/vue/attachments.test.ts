import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { useDropzone, useUploader } from "sendwich/vue";
import { afterEach } from "vitest";
import { commands, userEvent } from "vitest/browser";
import {
  createApp,
  createSSRApp,
  h,
  nextTick,
  reactive,
  ref,
  toRefs,
} from "vue";
import type { App } from "vue";
import { renderToString } from "vue/server-renderer";

import { attachments, Attachments, png, text, until } from "./fixtures.js";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly chooseFiles: (
      names: string[],
      timeout: number
    ) => Promise<{ multiple: boolean } | null>;
  }
}

const Events = Schema.Array(Schema.String);

const browser = {
  choose: (names: string[], timeout: number) =>
    Effect.promise(() => commands.chooseFiles(names, timeout)),
  click: (target: Element, options?: Parameters<typeof userEvent.click>[1]) =>
    Effect.promise(() => userEvent.click(target, options)),
  events: Effect.promise(
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the page reads the test server's event log with the browser's own fetch
    () => fetch("/test/events")
  ).pipe(
    Effect.flatMap((response) => Effect.promise(() => response.json())),
    Effect.flatMap(Schema.decodeUnknownEffect(Events)),
    Effect.orDie
  ),
  keyboard: (keys: string) => Effect.promise(() => userEvent.keyboard(keys)),
  render: (app: Parameters<typeof renderToString>[0]) =>
    Effect.promise(() => renderToString(app)),
  tab: Effect.promise(() => userEvent.tab()),
};

const choosing = (names: string[], timeout: number) =>
  Effect.gen(function* startChooser() {
    const chooser = yield* Effect.forkChild(browser.choose(names, timeout), {
      startImmediately: true,
    });

    yield* Effect.yieldNow;

    return chooser;
  });

const container = () => {
  const element = document.createElement("div");

  document.body.append(element);

  return element;
};

const apps = new Set<App>();

const mounted = (render: () => ReturnType<typeof h>) => {
  const errors: unknown[] = [];
  const warnings: string[] = [];
  const app = createApp({ render });

  app.config.errorHandler = (error) => {
    errors.push(error);
  };

  app.config.warnHandler = (message) => {
    warnings.push(message);
  };

  app.mount(container());
  apps.add(app);

  const unmount = () => {
    apps.delete(app);
    app.unmount();
  };

  return { errors, unmount, warnings };
};

const found = (selector: string) => {
  const element = document.querySelector(selector);

  if (!(element instanceof HTMLElement)) {
    throw new TypeError(`The page has no ${selector}`);
  }

  return element;
};

const all = (selector: string) => [...document.querySelectorAll(selector)];

const button = (label: string) => {
  const match = all("button").find((element) => element.textContent === label);

  if (match === undefined) {
    throw new TypeError(`The page has no ${label} button`);
  }

  return match;
};

const pickers = () => all("body > input[type=file]").length;

const counts = () => all(".count").map((count) => count.textContent);

const states = () =>
  all("li").map((item) =>
    item instanceof HTMLElement ? item.dataset.state : null
  );

const transferOf = (files: readonly File[]) => {
  const transfer = new DataTransfer();

  for (const file of files) {
    transfer.items.add(file);
  }

  return transfer;
};

const dropOn = (target: Element, files: readonly File[]) => {
  target.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: transferOf(files),
    })
  );
};

const typeInto = (target: Element, value: string) => {
  if (target instanceof HTMLInputElement) {
    target.value = value;
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
};

const ClickRoot = {
  setup: () => {
    const uploader = useUploader(attachments, {
      input: { ticketId: "T-1" },
    });

    const dz = useDropzone(uploader);
    const { files } = toRefs(uploader);

    return { dz, files };
  },
  template: `
    <div v-bind="dz.rootProps" id="zone">
      <input v-bind="dz.inputProps" />
      {{ dz.isDragging ? "release to add" : "drop or press Enter" }}
    </div>
    <p id="count">{{ files.length }}</p>
  `,
};

const pasteZone = (name: string) => ({
  setup: () => {
    const uploader = useUploader(attachments, {
      input: { ticketId: name },
    });

    const dz = useDropzone(uploader, { paste: true });

    return { dz, uploader };
  },
  template: `
    <div v-bind="dz.rootProps" id="${name}">
      <input v-bind="dz.inputProps" />
      <p class="count">{{ uploader.files.length }}</p>
    </div>
  `,
});

const pasted = (target: Element, files: readonly File[]) => {
  const event = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData: transferOf(files),
  });

  target.dispatchEvent(event);

  return event;
};

afterEach(() => {
  for (const app of apps) {
    app.unmount();
  }

  apps.clear();
  document.body.innerHTML = "";
});

describe("the documented attachments example", () => {
  it.live(
    "uploads dropped files with their captions and the input read at upload time",
    () =>
      Effect.gen(function* uploadAttachments() {
        const props = reactive({ ticketId: "T-1" });
        const { warnings } = mounted(() => h(Attachments, props));

        const root = found("[data-state]");

        expect([
          root.getAttribute("role"),
          root.getAttribute("tabindex"),
          root.dataset.state,
          found("input").getAttribute("accept"),
        ]).toStrictEqual([null, "0", "idle", "application/pdf,image/png"]);

        dropOn(root, [png("one.png"), png("two.png"), text("notes.txt")]);
        yield* until(() => all("li").length === 2);

        expect(states()).toStrictEqual(["idle", "idle"]);
        expect(
          all("[role=alert]").map((alert) => alert.textContent)
        ).toStrictEqual([
          "notes.txt is not an accepted type. Accepted types: application/pdf, image/png.",
        ]);

        typeInto(found("li input"), "Invoice");
        props.ticketId = "T-2";
        yield* Effect.promise(nextTick);

        yield* browser.click(button("Upload"));
        yield* until(() => states().every((state) => state === "complete"));

        const events = yield* browser.events;

        expect(
          events.filter((event) => event.startsWith("uploaded")).toSorted()
        ).toStrictEqual([
          "uploaded one.png ticket=T-2 caption=Invoice",
          "uploaded two.png ticket=T-2 caption=none",
        ]);
        expect(warnings).toStrictEqual([]);
      })
  );
});

describe("useDropzone", () => {
  it.live("ends the picker that open started when the component unmounts", () =>
    Effect.gen(function* unmountWithPickerOpen() {
      const { unmount } = mounted(() => h(Attachments, { ticketId: "T-6" }));

      const chooser = yield* choosing([], 300);

      found("[data-state] button").click();
      expect(pickers()).toBe(1);

      unmount();

      expect(pickers()).toBe(0);
      yield* Fiber.join(chooser);
    })
  );

  it.live(
    "takes a paste after a click on the noClick root and opens the picker only from browse",
    () =>
      Effect.gen(function* pasteOnNoClickRoot() {
        mounted(() => h(Attachments, { ticketId: "T-7" }));
        const root = found("[data-state]");
        const fromRoot = yield* choosing([], 1000);

        yield* browser.click(root, { position: { x: 1, y: 1 } });
        yield* browser.keyboard("{Enter}");
        const focused = document.activeElement === root;

        pasted(document.activeElement ?? document.body, [png("pasted.png")]);
        yield* until(() => all("li").length === 1);
        const rootChooser = yield* Fiber.join(fromRoot);
        const fromBrowse = yield* choosing(["browsed.png"], 5000);

        yield* browser.click(button("browse"));

        expect([
          focused,
          rootChooser,
          yield* Fiber.join(fromBrowse),
        ]).toStrictEqual([true, null, { multiple: true }]);
        yield* until(() => all("li").length === 2);
      })
  );

  it.live("adds a paste only to the zone it was made in", () =>
    Effect.gen(function* twoPasteZones() {
      mounted(() => h("div", [h(pasteZone("first")), h(pasteZone("second"))]));

      const event = pasted(found("#second input"), [png("pasted.png")]);

      yield* until(() => counts().includes("1"));
      expect([event.defaultPrevented, counts()]).toStrictEqual([
        true,
        ["0", "1"],
      ]);
    })
  );

  it.live("applies option changes made after mount", () =>
    Effect.gen(function* liveOptions() {
      const disabled = ref(false);
      const noClick = ref(true);
      const paste = ref(false);

      mounted(() =>
        h({
          setup: () => {
            const uploader = useUploader(attachments, {
              input: { ticketId: "T-10" },
            });

            const dz = useDropzone(uploader, {
              disabled,
              noClick: () => noClick.value,
              paste,
            });

            return { dz, uploader };
          },
          template: `
            <div v-bind="dz.rootProps" id="zone"><input v-bind="dz.inputProps" />Drop files</div>
            <p id="count">{{ uploader.files.length }}</p>
          `,
        })
      );

      const zone = found("#zone");
      const input = found("#zone input");

      disabled.value = true;
      yield* Effect.promise(nextTick);
      expect([
        zone.dataset.state,
        input instanceof HTMLInputElement && input.disabled,
      ]).toStrictEqual(["disabled", true]);

      disabled.value = false;
      yield* Effect.promise(nextTick);
      zone.click();
      expect(pickers()).toBe(0);

      noClick.value = false;
      yield* Effect.promise(nextTick);

      const chooser = yield* choosing(["clicked.png"], 5000);

      yield* browser.click(zone);
      expect([
        zone.getAttribute("role"),
        yield* Fiber.join(chooser),
      ]).toStrictEqual(["button", { multiple: true }]);
      yield* until(() => found("#count").textContent === "1");

      const ignored = pasted(zone, [png("ignored.png")]);

      yield* Effect.promise(nextTick);
      expect([
        ignored.defaultPrevented,
        found("#count").textContent,
      ]).toStrictEqual([false, "1"]);

      paste.value = true;
      yield* Effect.promise(nextTick);
      pasted(zone, [png("pasted.png")]);
      yield* until(() => found("#count").textContent === "2");

      noClick.value = true;
      yield* Effect.promise(nextTick);
      const withPaste = zone.getAttribute("tabindex");

      paste.value = false;
      yield* Effect.promise(nextTick);
      expect([withPaste, zone.getAttribute("tabindex")]).toStrictEqual([
        "0",
        null,
      ]);
    })
  );

  it.live(
    "makes a click root a keyboard button that tracks the drag state",
    () =>
      Effect.gen(function* clickRoot() {
        mounted(() => h(ClickRoot));

        const zone = found("#zone");

        expect([
          zone.getAttribute("role"),
          zone.getAttribute("tabindex"),
          zone.textContent?.trim(),
        ]).toStrictEqual(["button", "0", "drop or press Enter"]);

        zone.dispatchEvent(
          new DragEvent("dragenter", {
            bubbles: true,
            cancelable: true,
            dataTransfer: transferOf([png("dragged.png")]),
          })
        );
        yield* Effect.promise(nextTick);
        expect([zone.dataset.state, zone.textContent?.trim()]).toStrictEqual([
          "dragging",
          "release to add",
        ]);
        zone.dispatchEvent(new DragEvent("dragleave", { bubbles: true }));
        yield* Effect.promise(nextTick);
        expect(zone.dataset.state).toBe("idle");

        yield* browser.tab;
        expect(document.activeElement).toBe(zone);

        const chooser = yield* choosing(["keyed.png", "typed.png"], 5000);

        yield* browser.keyboard("{Enter}");
        expect(yield* Fiber.join(chooser)).toStrictEqual({
          multiple: true,
        });
        yield* until(() => found("#count").textContent === "2");
      })
  );
});

describe("useUploader", () => {
  it.live("aborts the upload in flight when the component unmounts", () =>
    Effect.gen(function* unmountMidUpload() {
      const { errors, unmount, warnings } = mounted(() =>
        h(Attachments, { ticketId: "T-4" })
      );

      dropOn(found("[data-state]"), [png("hold.png")]);
      yield* until(() => all("li").length === 1);
      yield* browser.click(button("Upload"));
      yield* until(() => states()[0] === "uploading");

      const holding = yield* Effect.repeat(browser.events, {
        until: (events) => events.some((event) => event.startsWith("holding")),
      }).pipe(Effect.timeout("5 seconds"), Effect.orDie);

      unmount();

      const events = yield* Effect.repeat(browser.events, {
        until: (seen) => seen.includes("closed POST before the response"),
      }).pipe(Effect.timeout("5 seconds"), Effect.orDie);

      expect(events.slice(holding.length - 1)).toStrictEqual([
        holding.at(-1),
        "closed POST before the response",
      ]);
      yield* Effect.sleep("100 millis");
      expect([errors, warnings]).toStrictEqual([[], []]);
    })
  );

  it.live("hydrates the server HTML without a mismatch warning", () =>
    Effect.gen(function* hydrate() {
      const html = yield* browser.render(
        createSSRApp(Attachments, { ticketId: "T-5" })
      );

      const element = container();

      element.innerHTML = html;

      const warnings: string[] = [];
      const app = createSSRApp(Attachments, { ticketId: "T-5" });

      app.config.warnHandler = (message) => {
        warnings.push(message);
      };

      app.mount(element);

      expect(warnings).toStrictEqual([]);
      expect(found("input").getAttribute("accept")).toBe(
        "application/pdf,image/png"
      );
      app.unmount();
    })
  );
});
