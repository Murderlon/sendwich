import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { useUploader } from "sendwich/svelte";
import { flushSync, hydrate, mount, unmount } from "svelte";
import { afterEach } from "vitest";
import { commands, userEvent } from "vitest/browser";

import Attachments from "./attachments.svelte";
import { attachments } from "./upload.js";
import type { AttachmentsUploader, FixtureProps } from "./upload.js";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly renderOnServer: (
      fixture: string,
      props: FixtureProps
    ) => Promise<{ readonly body: string; readonly fetches: number }>;
    readonly holdPosts: () => Promise<void>;
    readonly unroute: () => Promise<void>;
  }
}

const pngBytes = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
  ),
  (char) => char.codePointAt(0) ?? 0
);

const png = (name: string) => new File([pngBytes], name, { type: "image/png" });

const keep = (file: File) => file;

const refuse = (): false => false;

const browser = {
  click: (target: Element) => Effect.promise(() => userEvent.click(target)),
  fill: (target: Element, text: string) =>
    Effect.promise(() => userEvent.fill(target, text)),
  holdPosts: Effect.promise(() => commands.holdPosts()),
  renderOnServer: (props: FixtureProps) =>
    Effect.promise(() =>
      commands.renderOnServer("/test/svelte/attachments.svelte", props)
    ),
  unmount: (component: ReturnType<typeof mount>) =>
    Effect.promise(() => unmount(component)),
};

afterEach(() => {
  document.body.innerHTML = "";

  return commands.unroute();
});

const one = <E extends Element>(
  selector: string,
  kind: abstract new () => E
) => {
  const found = document.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new TypeError(`The page has no ${selector}`);
  }

  return found;
};

const target = () => {
  document.body.innerHTML = "<main></main>";

  return one("main", HTMLElement);
};

const all = (selector: string) => [
  ...document.querySelectorAll<HTMLElement>(selector),
];

const targets = (count: number) => {
  document.body.innerHTML = "<main></main>".repeat(count);

  return all("main");
};

const states = () => all("li").map((item) => item.dataset.state);

const pickers = () =>
  all('body > input[type="file"]').map((picker) =>
    picker.getAttribute("accept")
  );

const uploadButton = () =>
  one("body > main > button:last-of-type", HTMLButtonElement);

const browseButton = () => one(".browse", HTMLButtonElement);

const until = (done: () => boolean) =>
  Effect.repeat(Effect.sleep("10 millis"), { until: done }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orDie
  );

const transferOf = (files: readonly File[]) => {
  const transfer = new DataTransfer();

  for (const file of files) {
    transfer.items.add(file);
  }

  return transfer;
};

const drag = (type: string, files: readonly File[]) => {
  one(".drop", HTMLElement).dispatchEvent(
    new DragEvent(type, {
      bubbles: true,
      cancelable: true,
      dataTransfer: transferOf(files),
    })
  );
};

const drop = (files: readonly File[]) => {
  drag("drop", files);
};

const pasteFiles = (files: readonly File[], within: ParentNode = document) => {
  const note = within.querySelector(".drop textarea");

  if (note === null) {
    throw new TypeError("The page has no zone to paste into");
  }

  note.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: transferOf(files),
    })
  );
};

const pressEnter = (element: Element) => {
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    })
  );
};

const pick = (files: readonly File[]) => {
  const picker = one('body > input[type="file"]', HTMLInputElement);

  picker.files = transferOf(files).files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
};

const mounted = (disabled = false, main = target()) => {
  const props = $state({ disabled, ticketId: "T-1" });
  const exposed: AttachmentsUploader[] = [];

  const component = mount(Attachments, {
    props: {
      get disabled() {
        return props.disabled;
      },
      expose: (uploader: AttachmentsUploader) => {
        exposed.push(uploader);
      },
      get ticketId() {
        return props.ticketId;
      },
    },
    target: main,
  });

  flushSync();

  const [uploader] = exposed;

  if (uploader === undefined) {
    throw new TypeError("The fixture did not expose its uploader");
  }

  return { component, props, uploader };
};

describe("sendwich/svelte", () => {
  it.live(
    "renders on the server with no request and hydrates without a warning",
    () =>
      Effect.gen(function* renderAndHydrate() {
        const { body, fetches } = yield* browser.renderOnServer({
          ticketId: "T-1",
        });

        expect(fetches).toBe(0);
        expect(body).toContain(
          '<div data-state="idle" role="button" tabindex="0" class="drop"><input accept="image/*,application/pdf" multiple="" tabindex="-1" type="file" style="border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px"/> Drop files or press Enter to browse <textarea aria-label="Note"></textarea></div>'
        );

        const warnings: unknown[][] = [];
        const { warn } = console;

        console.warn = (...args: unknown[]) => {
          warnings.push(args);
        };

        const main = target();

        main.innerHTML = body;

        const component = hydrate(Attachments, {
          props: { ticketId: "T-1" },
          target: main,
        });

        flushSync();
        console.warn = warn;

        expect(warnings).toStrictEqual([]);
        expect(one(".drop", HTMLElement).dataset.state).toBe("idle");
        expect(one(".drop input", HTMLInputElement).accept).toBe(
          "image/*,application/pdf"
        );

        yield* browser.unmount(component);
      })
  );

  it.live("uploads dropped files with the ticket read at upload time", () =>
    Effect.gen(function* uploadDropped() {
      const { component, props, uploader } = mounted();
      const root = one(".drop", HTMLElement);

      expect([root.getAttribute("role"), root.tabIndex]).toStrictEqual([
        "button",
        0,
      ]);

      drop([
        png("first.png"),
        png("second.png"),
        new File(["hi"], "notes.txt", { type: "text/plain" }),
      ]);
      yield* until(() => all("li").length === 2);
      flushSync();
      expect([
        states(),
        all('[role="alert"]').map((alert) =>
          alert.textContent.startsWith("notes.txt")
        ),
      ]).toStrictEqual([["idle", "idle"], [true]]);

      yield* browser.fill(one("li input", HTMLInputElement), "Front door");
      props.ticketId = "T-2";
      flushSync();
      yield* browser.click(uploadButton());
      yield* until(() => uploader.status === "success");
      flushSync();

      expect(states()).toStrictEqual(["complete", "complete"]);
      expect(
        uploader.files.map((file) =>
          file.status === "complete" ? file.result : file.status
        )
      ).toStrictEqual([
        { caption: "Front door", name: "first.png", ticketId: "T-2" },
        { caption: null, name: "second.png", ticketId: "T-2" },
      ]);

      yield* browser.unmount(component);
    })
  );

  it.live("applies disabled changes made after mount to paste", () =>
    Effect.gen(function* pasteWhileEnabled() {
      const { component, props, uploader } = mounted(true);
      const root = one(".drop", HTMLElement);

      pasteFiles([png("while-disabled.png")]);
      yield* Effect.sleep("50 millis");
      flushSync();
      expect([root.dataset.state, uploader.files.length]).toStrictEqual([
        "disabled",
        0,
      ]);

      props.disabled = false;
      flushSync();
      pasteFiles([png("enabled.png")]);
      yield* until(() => uploader.files.length === 1);

      props.disabled = true;
      flushSync();
      pasteFiles([png("disabled-again.png")]);
      yield* Effect.sleep("50 millis");
      flushSync();

      expect([
        one(".drop", HTMLElement).dataset.state,
        uploader.files.map((file) => file.name),
      ]).toStrictEqual(["disabled", ["enabled.png"]]);

      yield* browser.unmount(component);
    })
  );

  it.live("ends an open picker when the component unmounts", () =>
    Effect.gen(function* pickerOnUnmount() {
      const { component } = mounted();

      one(".drop", HTMLElement).click();
      expect(pickers()).toStrictEqual(["image/*,application/pdf"]);

      yield* browser.unmount(component);

      expect(pickers()).toStrictEqual([]);
    })
  );

  it.live(
    "destroys the uploader on unmount mid-upload, settles its file as canceled, and resolves the click's upload() without an unhandled rejection",
    () =>
      Effect.gen(function* destroyOnUnmount() {
        const { component, uploader } = mounted();
        const unhandled: unknown[] = [];

        const record = (event: PromiseRejectionEvent) => {
          unhandled.push(event.reason);
        };

        globalThis.addEventListener("unhandledrejection", record);

        drop([png("held.png")]);
        yield* until(() => all("li").length === 1);
        yield* browser.holdPosts;
        yield* browser.click(uploadButton());
        yield* until(() => uploader.status === "uploading");
        flushSync();
        expect(uploadButton().disabled).toBe(true);

        yield* browser.unmount(component);
        uploader.add([png("after-unmount.png")]);
        yield* Effect.sleep("300 millis");
        globalThis.removeEventListener("unhandledrejection", record);

        expect([
          unhandled,
          uploader.getSnapshot().status,
          uploader.getSnapshot().files.map((file) => [file.name, file.status]),
        ]).toStrictEqual([[], "idle", [["held.png", "canceled"]]]);
      })
  );

  it.live("shows the dragging text while files are dragged over the zone", () =>
    Effect.gen(function* dragging() {
      const { component } = mounted();
      const root = one(".drop", HTMLElement);
      const text = () => [root.dataset.state, root.textContent.trim()];
      const idle = text();

      drag("dragenter", [png("over.png")]);
      flushSync();
      const over = text();

      drag("dragleave", [png("over.png")]);
      flushSync();

      expect([idle, over, text()]).toStrictEqual([
        ["idle", "Drop files or press Enter to browse"],
        ["dragging", "Release to add"],
        ["idle", "Drop files or press Enter to browse"],
      ]);

      yield* browser.unmount(component);
    })
  );

  it.live("opens a picker from a button outside the zone", () =>
    Effect.gen(function* openOutside() {
      const { component } = mounted();

      browseButton().click();

      expect(pickers()).toStrictEqual(["image/*,application/pdf"]);

      yield* browser.unmount(component);
    })
  );

  it.live("opens a picker on Enter on the zone", () =>
    Effect.gen(function* enterOnZone() {
      const { component } = mounted();

      pressEnter(one(".drop", HTMLElement));

      expect(pickers()).toStrictEqual(["image/*,application/pdf"]);

      yield* browser.unmount(component);
    })
  );

  it.live(
    "adds the file from a picker opened before the zone was disabled and enabled again",
    () =>
      Effect.gen(function* pickAcrossToggle() {
        const { component, props, uploader } = mounted();

        one(".drop", HTMLElement).click();
        props.disabled = true;
        flushSync();
        props.disabled = false;
        flushSync();
        pick([png("picked.png")]);
        yield* until(() => uploader.files.length === 1);

        expect([
          pickers(),
          uploader.files.map((file) => file.name),
        ]).toStrictEqual([[], ["picked.png"]]);

        yield* browser.unmount(component);
      })
  );

  it.live(
    "adds a file pasted inside the second of two pasting zones to the second uploader only",
    () =>
      Effect.gen(function* pasteIntoSecond() {
        const [firstMain, secondMain] = targets(2);

        if (firstMain === undefined || secondMain === undefined) {
          throw new TypeError("The page has no second main");
        }

        const first = mounted(false, firstMain);
        const second = mounted(false, secondMain);

        pasteFiles([png("second.png")], secondMain);
        yield* until(
          () => first.uploader.files.length + second.uploader.files.length > 0
        );
        yield* Effect.sleep("50 millis");

        expect(
          [first.uploader, second.uploader].map((uploader) =>
            uploader.files.map((file) => file.name)
          )
        ).toStrictEqual([[], ["second.png"]]);

        yield* browser.unmount(first.component);
        yield* browser.unmount(second.component);
      })
  );

  it("keeps an effect that adds files from tracking the state the options getter reads", () => {
    const album = $state({ refuse: false });
    let runs = 0;

    const stop = $effect.root(() => {
      const uploader = useUploader(attachments, () => ({
        input: { ticketId: "A-1" },
        onBeforeAdd: album.refuse ? refuse : keep,
      }));

      $effect(() => {
        runs += 1;
        uploader.add([png(`run-${runs}.png`)]);
      });
    });

    flushSync();
    album.refuse = true;
    flushSync();
    stop();

    expect(runs).toBe(1);
  });

  it.live(
    "reads the input and hooks from the options getter at each batch",
    () =>
      Effect.gen(function* liveOptions() {
        const album = $state({ refuse: false, ticketId: "A-1" });
        const uploaders: AttachmentsUploader[] = [];

        const stop = $effect.root(() => {
          uploaders.push(
            useUploader(attachments, () => ({
              input: { ticketId: album.ticketId },
              onBeforeAdd: album.refuse ? refuse : keep,
            }))
          );
        });

        const [uploader] = uploaders;

        if (uploader === undefined) {
          throw new TypeError("The root did not create its uploader");
        }

        uploader.add([png("first.png")]);
        album.ticketId = "A-2";

        const { completed } = yield* Effect.promise(() => uploader.upload());

        album.refuse = true;
        uploader.add([png("refused.png")]);

        expect([
          completed.map(({ result }) => result),
          uploader.getSnapshot().files.map(({ name }) => name),
        ]).toStrictEqual([
          [{ caption: null, name: "first.png", ticketId: "A-2" }],
          ["first.png"],
        ]);

        stop();
      })
  );
});
