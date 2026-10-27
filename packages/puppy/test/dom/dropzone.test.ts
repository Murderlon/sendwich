import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { createClient } from "puppy/client";
import { dropzone, fileInput, openPicker, paste } from "puppy/dom";
import type { RouteContract } from "puppy/server";
import { afterEach } from "vitest";
import { commands, userEvent } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly chooseFiles: (
      names: string[],
      timeout: number
    ) => Promise<{ accept: string | null; multiple: boolean } | null>;
  }
}

interface GalleryRouter {
  readonly $types?: {
    readonly routes: {
      readonly gallery: RouteContract & {
        readonly inputIn: undefined;
        readonly metaIn: undefined;
      };
    };
    readonly errorData: unknown;
  };
}

const config = {
  accept: [
    { maxSize: 10_000, pattern: "image/png" },
    { maxSize: 10_000, pattern: "application/pdf" },
  ],
  inputRequired: false,
  maxFiles: 10,
};

const uploaderOf = (sourceAccept?: readonly string[]) =>
  createClient<GalleryRouter>().gallery.uploader(
    sourceAccept === undefined ? { config } : { config, sourceAccept }
  );

type Uploader = ReturnType<typeof uploaderOf>;

const listed = (uploader: Uploader) =>
  uploader
    .getSnapshot()
    .files.map(({ name, relativePath }) => [name, relativePath]);

const listing = (uploader: Uploader, count: number) =>
  Effect.repeat(Effect.sleep("10 millis"), {
    until: () => uploader.getSnapshot().files.length >= count,
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.orDie,
    Effect.map(() => listed(uploader))
  );

const pngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

const png = (name: string) => new File(["png"], name, { type: "image/png" });

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks only hand the browser's Promises to Effect
const browser = {
  choose: (names: string[], timeout: number) =>
    Effect.promise(() => commands.chooseFiles(names, timeout)),
  click: (target: Element) => Effect.promise(() => userEvent.click(target)),
  copy: (item: ClipboardItem) =>
    Effect.promise(() => navigator.clipboard.write([item])),
  copyText: (text: string) =>
    Effect.promise(() => navigator.clipboard.writeText(text)),
  keyboard: (keys: string) => Effect.promise(() => userEvent.keyboard(keys)),
  tab: Effect.promise(() => userEvent.tab()),
};
// oxlint-enable typescript/promise-function-async

const choosing = (names: string[], timeout: number) =>
  Effect.gen(function* startChooser() {
    const chooser = yield* Effect.forkChild(browser.choose(names, timeout), {
      startImmediately: true,
    });

    yield* Effect.yieldNow;

    return chooser;
  });

const mount = (html: string) => {
  document.body.innerHTML = html;
};

const element = <E extends Element>(
  selector: string,
  kind: abstract new () => E
): E => {
  const found = document.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new TypeError(`The test page has no ${selector}`);
  }

  return found;
};

const html = (selector: string) => element(selector, HTMLElement);

const transferOf = (files: readonly File[]) => {
  const transfer = new DataTransfer();

  for (const file of files) {
    transfer.items.add(file);
  }

  return transfer;
};

const dragEvent = (type: string, files: readonly File[]) =>
  new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    dataTransfer: transferOf(files),
  });

const fire = (target: EventTarget, event: Event) => {
  target.dispatchEvent(event);

  return event.defaultPrevented;
};

type FakeEntry =
  | {
      readonly fullPath: string;
      readonly isFile: true;
      readonly isDirectory: false;
      readonly file: (success: (file: File) => void) => void;
    }
  | {
      readonly fullPath: string;
      readonly isFile: false;
      readonly isDirectory: true;
      readonly createReader: () => {
        readonly readEntries: (success: (entries: FakeEntry[]) => void) => void;
      };
    };

const fileEntry = (path: string): FakeEntry => ({
  file: (success) => {
    success(png(path.split("/").at(-1) ?? path));
  },
  fullPath: `/${path}`,
  isDirectory: false,
  isFile: true,
});

const directoryEntry = (
  path: string,
  children: readonly FakeEntry[]
): FakeEntry => ({
  createReader: () => {
    const batches = [children.slice(0, 1), children.slice(1), []];

    return {
      readEntries: (success) => {
        success(batches.shift() ?? []);
      },
    };
  },
  fullPath: `/${path}`,
  isDirectory: true,
  isFile: false,
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("dropzone", () => {
  it.live("opens the picker from the keyboard and adds the picked files", () =>
    Effect.gen(function* keyboardOpen() {
      mount(`<div id="zone">Drop files</div>`);
      const uploader = uploaderOf();
      const zone = html("#zone");

      dropzone(zone, uploader);

      expect([
        zone.getAttribute("role"),
        zone.tabIndex,
        zone.dataset.state,
      ]).toStrictEqual(["button", 0, "idle"]);

      yield* browser.tab;
      expect(document.activeElement).toBe(zone);

      const chooser = yield* choosing(["a.png", "b.png"], 5000);

      yield* browser.keyboard("{Enter}");

      expect(yield* Fiber.join(chooser)).toStrictEqual({
        accept: "image/png,application/pdf",
        multiple: true,
      });
      expect(yield* listing(uploader, 2)).toStrictEqual([
        ["a.png", null],
        ["b.png", null],
      ]);
    })
  );

  it.live(
    "leaves a noClick root to its own button, which opens the source accept picker",
    () =>
      Effect.gen(function* noClickRoot() {
        mount(
          `<div id="zone">Drop files or <button id="browse" type="button">browse</button></div>`
        );
        const uploader = uploaderOf(["image/png", "image/heic"]);
        const zone = html("#zone");

        dropzone(zone, uploader, { noClick: true });
        html("#browse").addEventListener("click", () => {
          openPicker(uploader);
        });

        expect([
          zone.getAttribute("role"),
          zone.getAttribute("tabindex"),
          zone.dataset.state,
        ]).toStrictEqual([null, null, "idle"]);

        const chooser = yield* choosing(["c.png"], 5000);

        yield* browser.click(html("#browse"));

        expect(yield* Fiber.join(chooser)).toStrictEqual({
          accept: "image/png,image/heic",
          multiple: true,
        });
        expect(yield* listing(uploader, 1)).toStrictEqual([["c.png", null]]);
      })
  );

  it.live("tracks data-state through a drag and adds the dropped files", () =>
    Effect.gen(function* dragAndDrop() {
      mount(`<div id="zone"><span id="label">Drop files</span></div>`);
      const uploader = uploaderOf();
      const zone = html("#zone");
      const label = html("#label");
      const files = [png("a.png"), png("b.png"), png("c.png")];

      dropzone(zone, uploader);

      fire(zone, dragEvent("dragenter", files));
      fire(label, dragEvent("dragenter", files));
      fire(zone, dragEvent("dragleave", files));
      const states = [zone.dataset.state];

      fire(label, dragEvent("dragleave", files));
      states.push(zone.dataset.state);
      fire(zone, dragEvent("dragenter", files));
      states.push(zone.dataset.state);

      expect([
        ...states,
        fire(zone, dragEvent("dragover", files)),
        fire(zone, dragEvent("drop", files)),
        zone.dataset.state,
      ]).toStrictEqual(["dragging", "idle", "dragging", true, true, "idle"]);
      expect(yield* listing(uploader, 3)).toStrictEqual([
        ["a.png", null],
        ["b.png", null],
        ["c.png", null],
      ]);
    })
  );

  it("ignores drags without files and everything while disabled", () => {
    mount(`<div id="text"></div><div id="off"></div>`);
    const uploader = uploaderOf();
    const text = html("#text");
    const off = html("#off");
    const words = new DataTransfer();

    words.setData("text/plain", "hello");
    dropzone(text, uploader);
    dropzone(off, uploader, { disabled: true });

    expect([
      fire(
        text,
        new DragEvent("dragenter", {
          bubbles: true,
          cancelable: true,
          dataTransfer: words,
        })
      ),
      text.dataset.state,
      fire(off, dragEvent("dragenter", [png("a.png")])),
      fire(off, dragEvent("drop", [png("a.png")])),
      off.dataset.state,
    ]).toStrictEqual([false, "idle", false, false, "disabled"]);
  });

  it.live("adds every file of a dropped folder with its relativePath", () =>
    Effect.gen(function* folderDrop() {
      mount(`<div id="zone"></div>`);
      const uploader = uploaderOf();
      const zone = html("#zone");

      const folder = directoryEntry("trip", [
        fileEntry("trip/a.png"),
        directoryEntry("trip/day-1", [
          fileEntry("trip/day-1/b.png"),
          fileEntry("trip/day-1/c.png"),
        ]),
      ]);

      const drop = new DragEvent("drop", { bubbles: true, cancelable: true });

      dropzone(zone, uploader);
      Object.defineProperty(drop, "dataTransfer", {
        value: {
          dropEffect: "none",
          items: [
            {
              getAsFile: () => null,
              kind: "file",
              webkitGetAsEntry: () => folder,
            },
            {
              getAsFile: () => png("loose.png"),
              kind: "file",
              webkitGetAsEntry: () => fileEntry("loose.png"),
            },
          ],
          types: ["Files"],
        },
      });

      expect(fire(zone, drop)).toBe(true);
      expect(yield* listing(uploader, 4)).toStrictEqual([
        ["a.png", "trip/a.png"],
        ["b.png", "trip/day-1/b.png"],
        ["c.png", "trip/day-1/c.png"],
        ["loose.png", null],
      ]);
    })
  );
});

describe("paste", () => {
  it.live(
    "adds an image pasted from the clipboard and leaves text pastes alone",
    () =>
      Effect.gen(function* pasteImage() {
        mount(`<textarea id="note"></textarea>`);
        const uploader = uploaderOf();
        const note = element("#note", HTMLTextAreaElement);

        const image = new Blob(
          [
            Uint8Array.from(
              atob(pngBase64),
              (char) => char.codePointAt(0) ?? 0
            ),
          ],
          { type: "image/png" }
        );

        const stop = paste(document, uploader);

        yield* browser.click(note);
        yield* browser.copyText("hello");
        yield* browser.keyboard("{Control>}v{/Control}");
        yield* browser.copy(new ClipboardItem({ "image/png": image }));
        yield* browser.keyboard("{Control>}v{/Control}");
        yield* listing(uploader, 1);
        stop();

        expect([
          uploader.getSnapshot().files.map(({ name, type }) => [name, type]),
          note.value,
        ]).toStrictEqual([[["image.png", "image/png"]], "hello"]);
      })
  );
});

describe("fileInput", () => {
  it("blocks the form with the browser's required check until a file is listed", () => {
    mount(
      `<form id="form"><div id="zone"><input id="input" /></div><button>Save</button></form>`
    );
    const uploader = uploaderOf();
    const form = element("#form", HTMLFormElement);
    const input = element("#input", HTMLInputElement);
    const submitted: string[] = [];

    dropzone(html("#zone"), uploader);
    fileInput(input, uploader, { required: true });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitted.push("submit");
    });

    expect([
      input.type,
      input.accept,
      input.multiple,
      input.required,
      input.tabIndex,
      input.style.position,
    ]).toStrictEqual([
      "file",
      "image/png,application/pdf",
      true,
      true,
      -1,
      "absolute",
    ]);

    form.requestSubmit();

    expect([
      [...submitted],
      input.validity.valueMissing,
      document.activeElement,
    ]).toStrictEqual([[], true, input]);

    uploader.add([png("a.png")]);
    form.requestSubmit();

    expect([submitted, input.required]).toStrictEqual([["submit"], false]);
  });
});

describe("cleanup", () => {
  it.live("removes every listener and attribute each binding added", () =>
    Effect.gen(function* cleanUp() {
      mount(
        `<div id="zone" style="color: red">Drop files</div><input id="input" style="color: blue" />`
      );
      const uploader = uploaderOf();
      const zone = html("#zone");
      const input = element("#input", HTMLInputElement);

      const cleanups = [
        dropzone(zone, uploader),
        fileInput(input, uploader, { required: true }),
        paste(document, uploader),
      ];

      for (const cleanup of cleanups) {
        cleanup();
      }

      const pasted = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transferOf([png("p.png")]),
      });

      const enter = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      });

      expect([
        fire(zone, dragEvent("dragenter", [png("a.png")])),
        zone.dataset.state,
        fire(zone, dragEvent("dragover", [png("a.png")])),
        fire(zone, dragEvent("drop", [png("a.png")])),
        fire(zone, enter),
        fire(document.body, pasted),
        zone.getAttribute("role"),
        zone.getAttribute("tabindex"),
        zone.getAttribute("style"),
        input.getAttribute("accept"),
        input.required,
        input.getAttribute("tabindex"),
        input.getAttribute("style"),
      ]).toStrictEqual([
        false,
        undefined,
        false,
        false,
        false,
        false,
        null,
        null,
        "color: red",
        null,
        false,
        null,
        "color: blue",
      ]);

      const chooser = yield* choosing(["late.png"], 1000);

      yield* browser.click(zone);
      input.files = transferOf([png("changed.png")]).files;
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect([yield* Fiber.join(chooser), listed(uploader)]).toStrictEqual([
        null,
        [],
      ]);
    })
  );
});
