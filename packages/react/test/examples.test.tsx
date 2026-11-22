import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { DropzoneUploader } from "puppy/dom";
import { Activity, StrictMode, useLayoutEffect } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { commands, userEvent } from "vitest/browser";

import { useDropzone, useUploader } from "../src/index.js";
import {
  attachments,
  avatar,
  AvatarField,
  ProfileForm,
  TicketAttachments,
} from "./examples.js";
import type { ServerLog } from "./log.js";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly chooseFiles: (
      names: string[],
      timeout: number
    ) => Promise<{ multiple: boolean } | null>;
    readonly faultServer: (
      failPosts: number,
      holdPosts: boolean
    ) => Promise<void>;
    readonly resetServer: () => Promise<void>;
    readonly serverLog: () => Promise<ServerLog>;
  }
}

const server = {
  fault: (failPosts: number, holdPosts: boolean) =>
    Effect.promise(() => commands.faultServer(failPosts, holdPosts)),
  log: Effect.promise(() => commands.serverLog()),
  logUntil: (done: (log: ServerLog) => boolean) =>
    Effect.repeat(
      Effect.promise(() => commands.serverLog()),
      { until: done }
    ).pipe(Effect.timeout("5 seconds"), Effect.orDie),
  reset: Effect.promise(() => commands.resetServer()),
};

const browser = {
  choose: (names: string[]) =>
    Effect.promise(() => commands.chooseFiles(names, 5000)),
  click: (target: Element) => Effect.promise(() => userEvent.click(target)),
  fill: (target: Element, text: string) =>
    Effect.promise(() => userEvent.fill(target, text)),
  keyboard: (keys: string) => Effect.promise(() => userEvent.keyboard(keys)),
  tab: Effect.promise(() => userEvent.tab()),
};

const eventually = <A,>(read: () => A, done: (value: A) => boolean) =>
  Effect.repeat(Effect.sleep("10 millis"), {
    until: () => done(read()),
  }).pipe(Effect.timeout("5 seconds"), Effect.orDie, Effect.map(read));

const mount = (element: ReactNode) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const container = document.createElement("div");

      document.body.append(container);
      const root = createRoot(container);

      flushSync(() => {
        root.render(<StrictMode>{element}</StrictMode>);
      });

      let mounted = true;

      return {
        container,
        rerender: (next: ReactNode) => {
          flushSync(() => {
            root.render(<StrictMode>{next}</StrictMode>);
          });
        },
        unmount: () => {
          if (mounted) {
            mounted = false;
            root.unmount();
          }
        },
      };
    }),
    ({ container, unmount }) =>
      Effect.sync(() => {
        unmount();
        container.remove();
      })
  );

const find = <E extends Element>(
  scope: ParentNode,
  selector: string,
  kind: abstract new () => E
): E => {
  const found = scope.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new TypeError(`The rendered example has no ${selector}`);
  }

  return found;
};

const pngBytes = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
  ),
  (char) => char.codePointAt(0) ?? 0
);

const png = (name: string) => new File([pngBytes], name, { type: "image/png" });

const transferOf = (files: readonly File[]) => {
  const transfer = new DataTransfer();

  for (const file of files) {
    transfer.items.add(file);
  }

  return transfer;
};

const drag = (target: Element, type: string, files: readonly File[]) => {
  target.dispatchEvent(
    new DragEvent(type, {
      bubbles: true,
      cancelable: true,
      dataTransfer: transferOf(files),
    })
  );
};

const states = (container: Element) =>
  Array.from(container.querySelectorAll("li"), (item) => [
    item.firstChild?.textContent ?? "",
    item.dataset.state ?? "",
  ]).toSorted(([left = ""], [right = ""]) => left.localeCompare(right));

const fileStates = (container: Element) =>
  Array.from(
    container.querySelectorAll("li"),
    (item) => item.dataset.state ?? ""
  ).toSorted((left, right) => left.localeCompare(right));

const pickers = () =>
  document.body.querySelectorAll(':scope > input[type="file"]').length;

const pickFile = (name: string) => {
  const picker = find(
    document.body,
    ':scope > input[type="file"]',
    HTMLInputElement
  );

  picker.files = transferOf([png(name)]).files;
  picker.dispatchEvent(new Event("change"));
};

const avatarIds = (container: Element) =>
  Array.from(
    container.querySelectorAll<HTMLInputElement>('input[name="avatar"]'),
    (input) => input.value
  );

describe("avatar", () => {
  it.live(
    "uploads a picked photo under StrictMode and posts the endpoint's id with the form",
    () =>
      Effect.gen(function* avatarForm() {
        yield* server.reset;
        const saved: FormData[] = [];

        const { container } = yield* mount(
          <ProfileForm
            saveProfile={(form) => {
              saved.push(form);
            }}
          />
        );

        const root = find(container, ".avatar-drop", HTMLElement);
        const input = find(container, 'input[type="file"]', HTMLInputElement);

        expect([
          root.getAttribute("role"),
          root.tabIndex,
          root.dataset.state,
          input.accept,
          input.multiple,
          input.required,
        ]).toStrictEqual(["button", 0, "idle", "image/png", false, true]);

        drag(root, "dragenter", [png("me.png")]);
        yield* eventually(
          () => root.dataset.state,
          (state) => state === "dragging"
        );
        drag(root, "dragleave", [png("me.png")]);
        yield* eventually(
          () => root.dataset.state,
          (state) => state === "idle"
        );

        yield* browser.tab;
        expect(document.activeElement).toBe(root);

        const chooser = yield* Effect.forkChild(browser.choose(["me.png"]), {
          startImmediately: true,
        });

        yield* Effect.yieldNow;
        yield* browser.keyboard("{Enter}");
        expect(yield* Fiber.join(chooser)).toStrictEqual({ multiple: false });

        const ids = yield* eventually(
          () => avatarIds(container),
          (found) => found.length === 1
        );

        expect(input.required).toBe(false);

        yield* browser.click(
          find(container, 'button[type="submit"]', HTMLElement)
        );
        yield* eventually(
          () => saved.length,
          (count) => count === 1
        );

        const log = yield* server.log;

        expect([
          ids,
          saved[0]?.getAll("avatar"),
          log.received.map(({ name, route }) => [route, name]),
        ]).toStrictEqual([["avatar-1"], ["avatar-1"], [["avatar", "me.png"]]]);
      })
  );

  it.live(
    "opens the picker on Space and ends an open picker on unmount under StrictMode",
    () =>
      Effect.gen(function* pickerLifecycle() {
        const forms: FormData[] = [];

        const { container, unmount } = yield* mount(
          <ProfileForm
            saveProfile={(form) => {
              forms.push(form);
            }}
          />
        );

        const root = find(container, ".avatar-drop", HTMLElement);
        const input = find(container, 'input[type="file"]', HTMLInputElement);

        root.focus();

        const bySpace = yield* Effect.forkChild(browser.choose([]), {
          startImmediately: true,
        });

        yield* Effect.yieldNow;
        yield* browser.keyboard("[Space>]");
        const beforeRelease = pickers();

        yield* browser.keyboard("[/Space]");
        expect(yield* Fiber.join(bySpace)).toStrictEqual({ multiple: false });
        const open = pickers();

        unmount();

        expect([
          input.disabled,
          beforeRelease,
          open,
          pickers(),
          forms.length,
        ]).toStrictEqual([false, 0, 1, 0, 0]);
      })
  );

  it.live("hydrates the server HTML without a warning", () =>
    Effect.gen(function* hydrate() {
      const errors: unknown[] = [];
      const html = renderToString(<AvatarField />);
      const container = document.createElement("div");

      container.innerHTML = html;
      document.body.append(container);
      const served = container.innerHTML;
      const original = console.error;

      console.error = (...args: unknown[]) => {
        errors.push(args);
      };

      const root = hydrateRoot(container, <AvatarField />, {
        onRecoverableError: (error) => {
          errors.push(error);
        },
      });

      yield* Effect.sleep("300 millis");
      console.error = original;

      expect([errors, container.innerHTML]).toStrictEqual([[], served]);
      root.unmount();
      container.remove();
    })
  );
});

describe("attachments", () => {
  it.live(
    "keeps the list when one file fails, then saves every id after a retry",
    () =>
      Effect.gen(function* ticketAttachments() {
        yield* server.reset;
        const saves: (readonly [string, readonly string[]])[] = [];

        const saveAttachments = (ticketId: string, ids: readonly string[]) => {
          saves.push([ticketId, ids]);

          return Promise.resolve();
        };

        const { container, rerender } = yield* mount(
          <TicketAttachments ticketId="t-1" saveAttachments={saveAttachments} />
        );

        rerender(
          <TicketAttachments ticketId="t-2" saveAttachments={saveAttachments} />
        );

        drag(find(container, '[role="button"]', HTMLElement), "drop", [
          png("a.png"),
          png("b.png"),
        ]);

        yield* eventually(
          () => states(container),
          (listed) => listed.length === 2
        );
        yield* browser.fill(
          find(container, 'input[aria-label="Caption for a.png"]', HTMLElement),
          "first caption"
        );
        yield* server.fault(1, false);
        yield* browser.click(
          find(container, 'button[type="submit"]', HTMLElement)
        );

        const settled = yield* eventually(
          () => fileStates(container),
          (listed) => listed.join(",") === "complete,failed"
        );

        expect(settled).toStrictEqual(["complete", "failed"]);
        yield* Effect.sleep("100 millis");
        expect(saves).toStrictEqual([]);
        expect(container.querySelector('li [role="alert"]')?.textContent).toBe(
          "The upload did not go through. Try again later."
        );

        yield* browser.click(
          find(container, 'li[data-state="failed"] button', HTMLElement)
        );
        yield* eventually(
          () => fileStates(container),
          (listed) => listed.join(",") === "complete,complete"
        );
        yield* browser.click(
          find(container, 'button[type="submit"]', HTMLElement)
        );
        yield* eventually(
          () => saves.length,
          (count) => count === 1
        );
        yield* eventually(
          () => states(container),
          (listed) => listed.length === 0
        );

        const log = yield* server.log;

        expect([saves[0]?.[0], saves[0]?.[1].length]).toStrictEqual(["t-2", 2]);
        expect(log.received.map(({ fields }) => fields.ticketId)).toStrictEqual(
          ["t-2", "t-2"]
        );
        expect(
          log.received
            .map(({ fields }) => fields.caption ?? "")
            .toSorted((left, right) => left.localeCompare(right))
        ).toStrictEqual(["", "first caption"]);
      })
  );

  it.live("aborts the uploads in flight when the form unmounts", () =>
    Effect.gen(function* unmountMidUpload() {
      yield* server.reset;
      yield* server.fault(0, true);

      const { container, unmount } = yield* mount(
        <TicketAttachments
          ticketId="t-3"
          saveAttachments={() => Promise.resolve()}
        />
      );

      drag(find(container, '[role="button"]', HTMLElement), "drop", [
        png("held.png"),
      ]);
      yield* eventually(
        () => states(container),
        (listed) => listed.length === 1
      );
      yield* browser.click(
        find(container, 'button[type="submit"]', HTMLElement)
      );
      yield* eventually(
        () => states(container),
        (listed) => listed[0]?.[1] === "uploading"
      );
      yield* server.logUntil((current) => current.posts === 1);
      unmount();

      const log = yield* server.logUntil(
        (current) => current.abortedPosts === 1
      );

      expect([log.posts, log.abortedPosts]).toStrictEqual([1, 1]);
    })
  );
});

describe("useUploader", () => {
  it.live("keeps command identities across renders", () =>
    Effect.gen(function* stableCommands() {
      const renders: (readonly unknown[])[] = [];
      const counts: number[] = [];
      const adds: ((files: Iterable<File>) => void)[] = [];

      const Probe = () => {
        const uploader = useUploader(avatar);

        counts.push(uploader.files.length);
        adds.push(uploader.add);
        renders.push([
          uploader.add,
          uploader.cancel,
          uploader.dismissRejection,
          uploader.getSnapshot,
          uploader.remove,
          uploader.reset,
          uploader.retry,
          uploader.setMeta,
          uploader.subscribe,
          uploader.upload,
        ]);

        return <p>{uploader.files.length}</p>;
      };

      yield* mount(<Probe />);
      adds[0]?.([png("one.png")]);
      yield* eventually(
        () => counts.at(-1),
        (count) => count === 1
      );

      const [first = []] = renders;

      expect(
        renders.map(
          (handles) =>
            handles.filter((handle, index) => handle !== first[index]).length
        )
      ).toStrictEqual(renders.map(() => 0));
      expect(counts.at(-1)).toBe(1);
    })
  );
});

describe("the bound uploader", () => {
  it.live(
    "exposes the picker's accept and clears every rejection on dismissRejection()",
    () =>
      Effect.gen(function* dismissAll() {
        const seen: (Pick<DropzoneUploader, "add"> &
          Pick<
            ReturnType<typeof useUploader>,
            "accept" | "dismissRejection" | "rejections"
          >)[] = [];

        const Probe = () => {
          const uploader = useUploader(avatar);

          seen.push(uploader);

          return <p>{uploader.rejections.length}</p>;
        };

        const refused = [
          new File(["one"], "one.txt", { type: "text/plain" }),
          new File(["two"], "two.txt", { type: "text/plain" }),
        ];

        yield* mount(<Probe />);
        seen.at(-1)?.add(refused);
        yield* eventually(
          () => seen.at(-1)?.rejections.length,
          (count) => count === 2
        );
        seen.at(-1)?.dismissRejection();

        const last = yield* eventually(
          () => seen.at(-1),
          (uploader) => uploader?.rejections.length === 0
        );

        expect([last?.accept, last?.rejections]).toStrictEqual([
          ["image/png"],
          [],
        ]);
      })
  );
});

type Handle = Pick<DropzoneUploader, "add" | "getSnapshot"> &
  Pick<ReturnType<typeof useUploader>, "upload">;

const countedAvatar = () => {
  const tally = { built: 0, destroyed: 0 };

  return {
    route: {
      uploader: (...options: Parameters<typeof avatar.uploader>) => {
        const built = avatar.uploader(...options);

        tally.built += 1;

        return {
          ...built,
          destroy: () => {
            tally.destroyed += 1;
            built.destroy();
          },
        };
      },
    },
    tally,
  };
};

const pasteFile = (target: Element, file: File) => {
  const event = new ClipboardEvent("paste", {
    bubbles: true,
    cancelable: true,
    clipboardData: transferOf([file]),
  });

  target.dispatchEvent(event);

  return event.defaultPrevented;
};

const PastingZone = ({ id }: { readonly id: string }) => {
  const uploader = useUploader(avatar);
  const dz = useDropzone(uploader, { paste: true });

  return (
    <div {...dz.rootProps} id={id}>
      <p>{uploader.files.map((file) => file.name).join(",")}</p>
    </div>
  );
};

describe("lifecycle", () => {
  it.live(
    "ignores commands after the final unmount and starts no request",
    () =>
      Effect.gen(function* afterUnmount() {
        yield* server.reset;
        const { route, tally } = countedAvatar();
        const handles: Handle[] = [];

        const Probe = () => {
          const uploader = useUploader(route, { autoUpload: true });

          handles.push(uploader);

          return <p>{uploader.files.length}</p>;
        };

        const { unmount } = yield* mount(<Probe />);

        const [handle] = handles;

        unmount();
        handle?.add([png("now.png")]);
        yield* Effect.sleep("10 millis");
        handle?.add([png("late.png")]);
        yield* Effect.sleep("300 millis");
        const log = yield* server.log;

        expect([
          tally,
          handle?.getSnapshot().files.map((file) => file.name),
          log.posts,
        ]).toStrictEqual([{ built: 1, destroyed: 1 }, [], 0]);
      })
  );

  it.live(
    "leaves an upload pending across unmount with no unhandled rejection",
    () =>
      Effect.gen(function* pendingAcrossUnmount() {
        yield* server.reset;
        yield* server.fault(0, true);
        const handles: Handle[] = [];
        const outcomes: string[] = [];
        const escaped: string[] = [];

        const record = (event: Event) => {
          escaped.push(event.type);
        };

        const Probe = () => {
          const uploader = useUploader(attachments, {
            input: { ticketId: "t-4" },
          });

          handles.push(uploader);

          return <p>{uploader.files.length}</p>;
        };

        const { container, unmount } = yield* mount(<Probe />);

        handles.at(-1)?.add([png("held.png")]);
        yield* eventually(
          () => container.textContent,
          (text) => text === "1"
        );
        window.addEventListener("unhandledrejection", record);
        handles
          .at(-1)
          ?.upload()
          .then(() => {
            outcomes.push("resolved");
          })
          .catch(() => {
            outcomes.push("rejected");
          });
        yield* server.logUntil((current) => current.posts === 1);
        unmount();

        const log = yield* server.logUntil(
          (current) => current.abortedPosts === 1
        );

        yield* Effect.sleep("200 millis");
        window.removeEventListener("unhandledrejection", record);

        expect([log.abortedPosts, outcomes, escaped]).toStrictEqual([
          1,
          [],
          [],
        ]);
      })
  );

  it.live("builds a fresh uploader when a hidden Activity shows again", () =>
    Effect.gen(function* activity() {
      const { route, tally } = countedAvatar();
      const handles: Handle[] = [];

      const Probe = () => {
        const uploader = useUploader(route);

        handles.push(uploader);

        return <p>{uploader.files.length}</p>;
      };

      const { container, rerender } = yield* mount(
        <Activity mode="visible">
          <Probe />
        </Activity>
      );

      rerender(
        <Activity mode="hidden">
          <Probe />
        </Activity>
      );
      yield* Effect.sleep("10 millis");
      rerender(
        <Activity mode="visible">
          <Probe />
        </Activity>
      );
      handles.at(-1)?.add([png("shown.png")]);

      const shown = yield* eventually(
        () => container.textContent,
        (text) => text === "1"
      );

      expect([shown, tally]).toStrictEqual(["1", { built: 2, destroyed: 1 }]);
    })
  );

  it.live("reads the new input in a child's layout effect", () =>
    Effect.gen(function* childLayoutUpload() {
      yield* server.reset;
      const handles: Handle[] = [];

      const Child = ({
        start,
        tick,
      }: {
        readonly start: Handle["upload"];
        readonly tick: number;
      }) => {
        useLayoutEffect(() => {
          if (tick > 0) {
            start().catch(() => null);
          }
        }, [start, tick]);

        return null;
      };

      const Tickets = ({ tick }: { readonly tick: number }) => {
        const uploader = useUploader(attachments, {
          input: { ticketId: `t-${tick}` },
        });

        handles.push(uploader);

        return (
          <>
            <p>{uploader.files.length}</p>
            <Child start={uploader.upload} tick={tick} />
          </>
        );
      };

      const { container, rerender } = yield* mount(<Tickets tick={0} />);

      handles.at(-1)?.add([png("ticket.png")]);
      yield* eventually(
        () => container.textContent,
        (text) => text === "1"
      );
      rerender(<Tickets tick={1} />);

      const log = yield* server.logUntil(
        (current) => current.received.length > 0
      );

      expect(log.received.map(({ fields }) => fields.ticketId)).toStrictEqual([
        "t-1",
      ]);
    })
  );

  it.live("keeps an open picker's selection when the options change", () =>
    Effect.gen(function* optionsChange() {
      const opens: (() => void)[] = [];

      interface Flags {
        readonly disabled: boolean;
        readonly noClick: boolean;
        readonly required: boolean;
      }

      const Zone = (flags: Flags) => {
        const uploader = useUploader(avatar);

        const dz = useDropzone(uploader, flags);

        opens.push(dz.open);

        return (
          <div {...dz.rootProps}>
            <input {...dz.inputProps} />
            <p>{uploader.files.map((file) => file.name).join(",")}</p>
          </div>
        );
      };

      const off = { disabled: false, noClick: false, required: false };
      const { container, rerender } = yield* mount(<Zone {...off} />);

      const rootOf = () => find(container, "div", HTMLDivElement).dataset.state;

      opens.at(-1)?.();
      rerender(<Zone disabled noClick required />);
      const whileDisabled = [rootOf(), pickers()];

      pickFile("off.png");
      opens.at(-1)?.();
      rerender(<Zone disabled={false} noClick required />);
      opens.at(-1)?.();
      rerender(<Zone {...off} />);
      pickFile("on.png");

      const listed = yield* eventually(
        () => container.textContent,
        (text) => text === "on.png"
      );

      expect([whileDisabled, [rootOf(), pickers(), listed]]).toStrictEqual([
        ["disabled", 1],
        ["idle", 0, "on.png"],
      ]);
    })
  );

  it.live("keeps paste and open() off while the dropzone is disabled", () =>
    Effect.gen(function* disabledZone() {
      const opens: (() => void)[] = [];

      const Zone = ({ disabled }: { readonly disabled: boolean }) => {
        const uploader = useUploader(avatar);

        const dz = useDropzone(uploader, { disabled, paste: true });

        opens.push(dz.open);

        return (
          <div {...dz.rootProps}>
            <input {...dz.inputProps} />
            <p>{uploader.files.map((file) => file.name).join(",")}</p>
          </div>
        );
      };

      const { container, rerender } = yield* mount(<Zone disabled />);
      const inside = find(container, "p", HTMLParagraphElement);
      const pastedWhileDisabled = pasteFile(inside, png("off.png"));

      opens.at(-1)?.();
      const pickersWhileDisabled = pickers();

      yield* Effect.sleep("100 millis");

      const whileDisabled = [
        pastedWhileDisabled,
        pickersWhileDisabled,
        container.textContent,
      ];

      rerender(<Zone disabled={false} />);
      const pastedWhileEnabled = pasteFile(inside, png("on.png"));

      opens.at(-1)?.();
      const pickersWhileEnabled = pickers();

      const listed = yield* eventually(
        () => container.textContent,
        (text) => text === "on.png"
      );

      expect([
        whileDisabled,
        [pastedWhileEnabled, pickersWhileEnabled, listed],
      ]).toStrictEqual([
        [false, 0, ""],
        [true, 1, "on.png"],
      ]);
    })
  );

  it.live(
    "adds a file pasted inside the second dropzone to that zone's uploader only",
    () =>
      Effect.gen(function* twoZones() {
        const { container } = yield* mount(
          <>
            <PastingZone id="first" />
            <PastingZone id="second" />
          </>
        );

        const textOf = (id: string) =>
          find(container, `#${id} p`, HTMLParagraphElement).textContent;

        const pasted = pasteFile(
          find(container, "#second p", HTMLParagraphElement),
          png("second.png")
        );

        yield* Effect.sleep("100 millis");

        expect([pasted, textOf("first"), textOf("second")]).toStrictEqual([
          true,
          "",
          "second.png",
        ]);
      })
  );

  it.live("applies paste and noClick changes after mount", () =>
    Effect.gen(function* liveOptions() {
      interface Flags {
        readonly noClick: boolean;
        readonly paste: boolean;
      }

      const Zone = (flags: Flags) => {
        const uploader = useUploader(avatar);
        const dz = useDropzone(uploader, flags);

        return (
          <div {...dz.rootProps}>
            <input {...dz.inputProps} />
            <p>{uploader.files.map((file) => file.name).join(",")}</p>
          </div>
        );
      };

      const { container, rerender } = yield* mount(
        <Zone noClick paste={false} />
      );

      const seen = function* seen(name: string) {
        const pasted = pasteFile(
          find(container, "p", HTMLParagraphElement),
          png(name)
        );

        find(container, "div", HTMLDivElement).click();
        yield* Effect.sleep("100 millis");

        return [pasted, pickers(), container.textContent];
      };

      const whileOff = yield* seen("off.png");

      rerender(<Zone noClick={false} paste />);
      const whileOn = yield* seen("on.png");

      rerender(<Zone noClick paste={false} />);
      const whileOffAgain = yield* seen("again.png");

      expect([whileOff, whileOn, whileOffAgain]).toStrictEqual([
        [false, 0, ""],
        [true, 1, "on.png"],
        [false, 1, "on.png"],
      ]);
    })
  );
});
