import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { httpUpload } from "sendwich/client";
import {
  createDropzone,
  dropzone,
  fileInput,
  openPicker,
  paste,
} from "sendwich/dom";
import { afterEach, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly chooser: (timeout: number) => Promise<{
      accept: string | null;
      attached: boolean;
      multiple: boolean;
    } | null>;
    readonly choose: (names: string[]) => Promise<void>;
  }
}

const gallery = httpUpload({
  accept: ["image/png", "application/pdf"],
  maxFiles: 10,
  maxSize: 10_000,
  url: "/api/upload",
});

const uploaderOf = (accept?: readonly string[]) =>
  gallery.uploader(accept === undefined ? {} : { source: { accept } });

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

const browser = {
  choose: (names: string[]) => Effect.promise(() => commands.choose(names)),
  chooser: (timeout: number) => Effect.promise(() => commands.chooser(timeout)),
  click: (target: Element) => Effect.promise(() => userEvent.click(target)),
  copy: (item: ClipboardItem) =>
    Effect.promise(() => navigator.clipboard.write([item])),
  copyText: (text: string) =>
    Effect.promise(() => navigator.clipboard.writeText(text)),
  keyboard: (keys: string) => Effect.promise(() => userEvent.keyboard(keys)),
  tab: Effect.promise(() => userEvent.tab()),
};

const choosing = (timeout: number) =>
  Effect.gen(function* startChooser() {
    const chooser = yield* Effect.forkChild(browser.chooser(timeout), {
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

const pickers = () => document.querySelectorAll("input[type=file]").length;

const ignore = () => {};

const attributesOf = (target: Element) =>
  Object.fromEntries(
    [...target.attributes].map(({ name, value }) => [name, value])
  );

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
  vi.unstubAllGlobals();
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

      const chooser = yield* choosing(5000);

      yield* browser.keyboard("{Enter}");

      expect(yield* Fiber.join(chooser)).toStrictEqual({
        accept: "image/png,application/pdf",
        attached: true,
        multiple: true,
      });
      yield* browser.choose(["a.png", "b.png"]);
      expect(yield* listing(uploader, 2)).toStrictEqual([
        ["a.png", null],
        ["b.png", null],
      ]);
    })
  );

  it.live("opens no picker on Enter in a field inside the zone", () =>
    Effect.gen(function* enterInField() {
      mount(`<div id="zone"><textarea id="note"></textarea></div>`);
      const zone = html("#zone");

      dropzone(zone, uploaderOf());
      element("#note", HTMLTextAreaElement).focus();
      const fromField = yield* choosing(500);

      yield* browser.keyboard("{Enter}");
      const fieldChooser = yield* Fiber.join(fromField);

      zone.focus();
      const fromZone = yield* choosing(5000);

      yield* browser.keyboard("{Enter}");

      expect([
        fieldChooser,
        (yield* Fiber.join(fromZone))?.attached,
      ]).toStrictEqual([null, true]);
    })
  );

  it.live(
    "runs a button inside the zone without opening the zone's picker, and opens it from the zone's own text",
    () =>
      Effect.gen(function* clickInZone() {
        mount(
          `<div id="zone"><span id="text">Drop files</span><button id="retry" type="button">Retry</button></div>`
        );
        const zone = html("#zone");
        const clicks: string[] = [];

        html("#retry").addEventListener("click", () => {
          clicks.push("retry");
        });
        dropzone(zone, uploaderOf());
        const fromButton = yield* choosing(500);

        yield* browser.click(html("#retry"));
        const buttonChooser = yield* Fiber.join(fromButton);
        const fromText = yield* choosing(5000);

        yield* browser.click(html("#text"));

        expect([
          clicks,
          buttonChooser,
          (yield* Fiber.join(fromText))?.attached,
        ]).toStrictEqual([["retry"], null, true]);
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

        const chooser = yield* choosing(5000);

        yield* browser.click(html("#browse"));

        expect(yield* Fiber.join(chooser)).toStrictEqual({
          accept: "image/png,image/heic",
          attached: true,
          multiple: true,
        });
        yield* browser.choose(["c.png"]);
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

  it.live("keeps the picker in the document until a pick or a cancel", () =>
    Effect.gen(function* pickerLifetime() {
      mount(`<button id="browse" type="button">browse</button>`);
      const uploader = uploaderOf();

      html("#browse").addEventListener("click", () => {
        openPicker(uploader);
      });

      const chooser = yield* choosing(5000);

      yield* browser.click(html("#browse"));
      const opened = yield* Fiber.join(chooser);
      const whileOpen = pickers();

      yield* browser.choose(["a.png"]);
      const afterPick = pickers();

      openPicker(uploader);
      const beforeCancel = pickers();

      document
        .querySelector("input[type=file]")
        ?.dispatchEvent(new Event("cancel"));

      expect([
        opened?.attached,
        whileOpen,
        afterPick,
        beforeCancel,
        pickers(),
        yield* listing(uploader, 1),
      ]).toStrictEqual([true, 1, 0, 1, 0, [["a.png", null]]]);
    })
  );

  it.live(
    "opens the picker on a Space release after a press and keeps Space from scrolling",
    () =>
      Effect.gen(function* spaceOpen() {
        mount(`<div id="zone">Drop files</div>`);
        const uploader = uploaderOf();
        const zone = html("#zone");
        const scrolls: boolean[] = [];

        dropzone(zone, uploader);
        yield* browser.tab;
        document.addEventListener("keydown", (event) => {
          scrolls.push(!event.defaultPrevented);
        });

        fire(zone, new KeyboardEvent("keyup", { bubbles: true, key: " " }));
        const onReleaseOnly = pickers();
        const early = yield* choosing(500);

        yield* browser.keyboard("[Space>]");
        const onPress = yield* Fiber.join(early);
        const late = yield* choosing(5000);

        yield* browser.keyboard("[/Space]");

        expect([
          onReleaseOnly,
          onPress,
          scrolls,
          (yield* Fiber.join(late))?.attached,
        ]).toStrictEqual([0, null, [false], true]);
      })
  );

  it("opens one picker when the dropzone is the body itself", () => {
    mount(`<h1 id="title">Gallery</h1>`);
    const uploader = uploaderOf();
    const errors: unknown[] = [];

    const record = (event: ErrorEvent) => {
      errors.push(event.error);
    };

    globalThis.addEventListener("error", record);
    const stop = dropzone(document.body, uploader);

    html("#title").click();
    const opened = pickers();

    stop();
    globalThis.removeEventListener("error", record);

    expect([opened, errors, pickers()]).toStrictEqual([1, [], 0]);
  });

  it("ends its pickers when the last subscription leaves and opens again on the next", () => {
    mount("");
    const controller = createDropzone(uploaderOf(), { noClick: true });
    const first = controller.subscribe(ignore);
    const second = controller.subscribe(ignore);

    controller.open();
    controller.open();
    first();
    first();
    const oneSubscribed = pickers();

    second();
    const noneSubscribed = pickers();
    const again = controller.subscribe(ignore);

    controller.open();
    const resubscribed = pickers();

    again();

    expect([
      oneSubscribed,
      noneSubscribed,
      resubscribed,
      pickers(),
    ]).toStrictEqual([2, 0, 1, 0]);
  });

  it("reads its options when each handler runs", () => {
    mount(`<div id="zone">Drop files</div>`);
    const zone = html("#zone");
    const uploader = uploaderOf();
    const options = { disabled: false, noClick: false, required: true };
    const controller = createDropzone(uploader, options);
    const stop = controller.subscribe(() => {});

    const pick = (name: string) => {
      const picker = element("body > input[type=file]", HTMLInputElement);

      picker.files = transferOf([png(name)]).files;
      picker.dispatchEvent(new Event("change"));
    };

    controller.open();
    options.disabled = true;
    const whileDisabled = controller.getSnapshot();

    pick("off.png");
    controller.open();
    controller.paste({
      clipboardData: transferOf([png("pasted.png")]),
      defaultPrevented: false,
      preventDefault: () => {},
    });
    const opensWhileDisabled = pickers();

    options.disabled = false;
    controller.open();
    options.noClick = true;
    controller.pick.click({ currentTarget: zone, target: zone });
    controller.pick.keydown({
      currentTarget: zone,
      key: "Enter",
      preventDefault: () => {},
      target: zone,
    });
    const opensWithNoClick = pickers();

    pick("on.png");
    const { root } = controller.getSnapshot();

    options.noClick = false;
    controller.pick.click();
    const opensWithoutEvent = pickers();

    stop();

    expect([
      [whileDisabled.state, whileDisabled.input.disabled, opensWhileDisabled],
      [opensWithNoClick, root],
      listed(uploader),
      opensWithoutEvent,
    ]).toStrictEqual([
      ["disabled", true, 0],
      [1, { "data-state": "idle" }],
      [["on.png", null]],
      1,
    ]);
  });
});

const pngImage = () =>
  new Blob(
    [Uint8Array.from(atob(pngBase64), (char) => char.codePointAt(0) ?? 0)],
    { type: "image/png" }
  );

describe("paste", () => {
  it.live(
    "adds an image pasted from the clipboard and leaves text pastes alone",
    () =>
      Effect.gen(function* pasteImage() {
        mount(`<textarea id="note"></textarea>`);
        const uploader = uploaderOf();
        const note = element("#note", HTMLTextAreaElement);

        const stop = paste(document, uploader);

        yield* browser.click(note);
        yield* browser.copyText("hello");
        yield* browser.keyboard("{Control>}v{/Control}");
        yield* browser.copy(new ClipboardItem({ "image/png": pngImage() }));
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

const pasteOf = (transfer: DataTransfer) =>
  new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData: transfer,
  });

describe("dropzone paste", () => {
  it.live(
    "adds an image pasted inside the second zone and leaves the first zone on the page alone",
    () =>
      Effect.gen(function* pasteIntoOneZone() {
        mount(
          `<div id="a"><textarea></textarea></div><div id="b"><textarea id="note-b"></textarea></div>`
        );
        const a = uploaderOf();
        const b = uploaderOf();

        const stops = [
          dropzone(html("#a"), a, { noClick: true, paste: true }),
          dropzone(html("#b"), b, { noClick: true, paste: true }),
        ];

        yield* browser.click(element("#note-b", HTMLTextAreaElement));
        yield* browser.copy(new ClipboardItem({ "image/png": pngImage() }));
        yield* browser.keyboard("{Control>}v{/Control}");
        yield* listing(b, 1);

        for (const stop of stops) {
          stop();
        }

        expect([listed(a), listed(b)]).toStrictEqual([
          [],
          [["image.png", null]],
        ]);
      })
  );

  it.live(
    "takes a paste on a noClick root focused by a click or a Tab, and leaves the picker to its own button",
    () =>
      Effect.gen(function* pasteOnNoClickRoot() {
        mount(
          `<input id="before" /><div id="zone" style="height: 200px; user-select: none">Drop files or <button id="browse" type="button">browse</button></div>`
        );
        const uploader = uploaderOf(["image/png", "image/heic"]);
        const zone = html("#zone");
        const focused = () => document.activeElement === zone;

        dropzone(zone, uploader, { noClick: true, paste: true });
        html("#browse").addEventListener("click", () => {
          openPicker(uploader);
        });

        const fromRoot = yield* choosing(1000);

        yield* browser.click(zone);
        const clicked = focused();

        yield* browser.keyboard("{Enter}");
        yield* browser.keyboard(" ");
        yield* browser.copy(new ClipboardItem({ "image/png": pngImage() }));
        yield* browser.keyboard("{Control>}v{/Control}");
        const afterClick = yield* listing(uploader, 1);

        uploader.remove(uploader.getSnapshot().files[0]?.id ?? "");
        yield* browser.click(html("#before"));
        yield* browser.tab;
        const tabbed = focused();

        yield* browser.keyboard("{Control>}v{/Control}");
        const afterTab = yield* listing(uploader, 1);
        const rootChooser = yield* Fiber.join(fromRoot);
        const fromBrowse = yield* choosing(5000);

        yield* browser.click(html("#browse"));

        expect([
          zone.getAttribute("role"),
          zone.getAttribute("tabindex"),
          clicked,
          afterClick,
          tabbed,
          afterTab,
          rootChooser,
          yield* Fiber.join(fromBrowse),
        ]).toStrictEqual([
          null,
          "0",
          true,
          [["image.png", null]],
          true,
          [["image.png", null]],
          null,
          { accept: "image/png,image/heic", attached: true, multiple: true },
        ]);
      })
  );

  it("adds files pasted inside an enabled zone that no other handler took", () => {
    mount(
      `<div id="on"><span id="inside">Drop files</span></div><div id="off">Drop files</div>`
    );
    const on = uploaderOf();
    const off = uploaderOf();
    const inside = html("#inside");
    const text = new DataTransfer();

    text.setData("text/plain", "hello");

    const stops = [
      dropzone(html("#on"), on, { paste: true }),
      dropzone(html("#off"), off, { disabled: true, paste: true }),
    ];

    const withFile = fire(inside, pasteOf(transferOf([png("p.png")])));
    const withText = fire(inside, pasteOf(text));

    const outside = fire(
      document.body,
      pasteOf(transferOf([png("outside.png")]))
    );

    const whileDisabled = fire(
      html("#off"),
      pasteOf(transferOf([png("off.png")]))
    );

    inside.addEventListener(
      "paste",
      (event) => {
        event.preventDefault();
      },
      { once: true }
    );
    fire(inside, pasteOf(transferOf([png("taken.png")])));

    for (const stop of stops) {
      stop();
    }

    const afterStop = fire(inside, pasteOf(transferOf([png("late.png")])));

    expect([
      withFile,
      withText,
      outside,
      whileDisabled,
      afterStop,
      listed(on),
      listed(off),
    ]).toStrictEqual([true, false, false, false, false, [["p.png", null]], []]);
  });
});

describe("fileInput", () => {
  it("blocks the form with the browser's required check until a file is listed, and leaves the input's look and tab order to the page", () => {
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
      input.getAttribute("style"),
    ]).toStrictEqual([
      "file",
      "image/png,application/pdf",
      true,
      true,
      0,
      null,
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

  it.each([
    [
      "the handle's accept",
      () => uploaderOf(),
      "image/png,application/pdf",
      true,
    ],
    [
      "source.accept over the handle's accept",
      () => uploaderOf(["image/png", "image/heic"]),
      "image/png,image/heic",
      true,
    ],
    [
      "one file for maxFiles 1",
      () =>
        httpUpload({
          accept: ["image/png"],
          maxFiles: 1,
          url: "/api/upload",
        }).uploader(),
      "image/png",
      false,
    ],
  ])(
    "renders the input's accept and multiple from %s",
    (_case, uploader, accept, multiple) => {
      mount(`<input id="input" />`);
      const input = element("#input", HTMLInputElement);

      fileInput(input, uploader());

      expect([input.accept, input.multiple]).toStrictEqual([accept, multiple]);
    }
  );

  it("adds the changed files and clears the input so the same file can be picked again", () => {
    mount(`<input id="input" />`);
    const uploader = uploaderOf();
    const input = element("#input", HTMLInputElement);

    fileInput(input, uploader);
    input.files = transferOf([png("c.png")]).files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect([input.value, listed(uploader)]).toStrictEqual([
      "",
      [["c.png", null]],
    ]);
  });

  it("ignores a change while disabled and renders the input disabled", () => {
    mount(`<input id="input" />`);
    const uploader = uploaderOf();
    const input = element("#input", HTMLInputElement);
    const controller = createDropzone(uploader, { disabled: true });

    fileInput(input, uploader, { disabled: true });
    input.files = transferOf([png("a.png")]).files;
    controller.input.change({ target: input });
    input.files = transferOf([png("b.png")]).files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect([
      controller.getSnapshot().input.disabled,
      input.disabled,
      input.files.length,
      listed(uploader),
    ]).toStrictEqual([true, true, 0, []]);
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
        dropzone(zone, uploader, { paste: true }),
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
        fire(zone, pasted),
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

      const chooser = yield* choosing(1000);

      yield* browser.click(zone);
      input.files = transferOf([png("changed.png")]).files;
      input.dispatchEvent(new Event("change", { bubbles: true }));

      expect([yield* Fiber.join(chooser), listed(uploader)]).toStrictEqual([
        null,
        [],
      ]);
    })
  );

  it("restores the attributes each binding overwrote", () => {
    mount(
      `<div id="zone" role="region" tabindex="3" data-state="custom"></div><input id="input" type="text" accept=".csv" required multiple tabindex="4" disabled />`
    );
    const uploader = uploaderOf();
    const zone = html("#zone");
    const input = element("#input", HTMLInputElement);
    const before = [attributesOf(zone), attributesOf(input)];
    const cleanups = [dropzone(zone, uploader), fileInput(input, uploader)];
    const during = [zone.getAttribute("role"), input.type, input.disabled];

    for (const cleanup of cleanups) {
      cleanup();
    }

    expect([during, attributesOf(zone), attributesOf(input)]).toStrictEqual([
      ["button", "file", false],
      ...before,
    ]);
  });

  it.live("ends a picker that is still open when its owner cleans up", () =>
    Effect.gen(function* pendingPicker() {
      mount(
        `<div id="zone">Drop files</div><button id="browse" type="button">browse</button>`
      );
      const uploader = uploaderOf();
      const zone = html("#zone");
      const stop = dropzone(zone, uploader);
      const browse = new AbortController();

      html("#browse").addEventListener("click", () => {
        openPicker(uploader, { signal: browse.signal });
      });

      const fromZone = yield* choosing(5000);

      yield* browser.click(zone);
      yield* Fiber.join(fromZone);
      stop();
      const afterStop = pickers();

      yield* browser.choose(["late.png"]);

      const fromButton = yield* choosing(5000);

      yield* browser.click(html("#browse"));
      yield* Fiber.join(fromButton);
      browse.abort();
      const afterAbort = pickers();

      yield* browser.choose(["later.png"]);
      yield* Effect.sleep("50 millis");

      expect([afterStop, afterAbort, listed(uploader)]).toStrictEqual([
        0,
        0,
        [],
      ]);
    })
  );
});
