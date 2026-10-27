import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { createClient } from "puppy/client";
import type { RouteConfig } from "puppy/server";
import { StrictMode } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { commands, userEvent } from "vitest/browser";

import { useUploader } from "../src/index.js";
import { AvatarField, ProfileForm, TicketAttachments } from "./examples.js";
import type { ServerLog, UploadRouter } from "./router.js";

declare module "vitest/browser" {
  interface BrowserCommands {
    readonly avatarConfig: () => Promise<RouteConfig<UploadRouter>["avatar"]>;
    readonly chooseFiles: (
      names: string[],
      timeout: number
    ) => Promise<{ multiple: boolean } | null>;
    readonly faultServer: (
      failPuts: number,
      holdPuts: boolean
    ) => Promise<void>;
    readonly resetServer: () => Promise<void>;
    readonly serverLog: () => Promise<ServerLog>;
    readonly verifyAvatars: (refs: string[]) => Promise<unknown[]>;
  }
}

// oxlint-disable typescript/promise-function-async -- the Effect diagnostics forbid async functions, and these thunks only hand the browser's Promises to Effect
const server = {
  avatarConfig: Effect.promise(() => commands.avatarConfig()),
  fault: (failPuts: number, holdPuts: boolean) =>
    Effect.promise(() => commands.faultServer(failPuts, holdPuts)),
  log: Effect.promise(() => commands.serverLog()),
  reset: Effect.promise(() => commands.resetServer()),
  verifyAvatars: (refs: string[]) =>
    Effect.promise(() => commands.verifyAvatars(refs)),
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
// oxlint-enable typescript/promise-function-async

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

const avatarRefs = (container: Element) =>
  Array.from(
    container.querySelectorAll<HTMLInputElement>('input[name="avatar"]'),
    (input) => input.value
  );

describe("avatar", () => {
  it.live(
    "uploads a picked photo under StrictMode and posts its ref with the form",
    () =>
      Effect.gen(function* avatarForm() {
        yield* server.reset;
        const config = yield* server.avatarConfig;
        const saved: FormData[] = [];

        const { container } = yield* mount(
          <ProfileForm
            config={config}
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

        const refs = yield* eventually(
          () => avatarRefs(container),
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

        expect(saved[0]?.getAll("avatar")).toStrictEqual(refs);
        expect(yield* server.verifyAvatars(refs)).toStrictEqual([
          { userId: "test-user" },
        ]);
      })
  );

  it.live(
    "opens the picker on Space and ends an open picker on unmount under StrictMode",
    () =>
      Effect.gen(function* pickerLifecycle() {
        const config = yield* server.avatarConfig;
        const forms: FormData[] = [];

        const { container, unmount } = yield* mount(
          <ProfileForm
            config={config}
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
      const config = yield* server.avatarConfig;
      const errors: unknown[] = [];
      const html = renderToString(<AvatarField config={config} />);
      const container = document.createElement("div");

      container.innerHTML = html;
      document.body.append(container);
      const served = container.innerHTML;
      const original = console.error;

      console.error = (...args: unknown[]) => {
        errors.push(args);
      };

      const root = hydrateRoot(container, <AvatarField config={config} />, {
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
    "keeps the list when one file fails, then saves every ref after a retry",
    () =>
      Effect.gen(function* attachments() {
        yield* server.reset;
        const saves: (readonly [string, readonly string[]])[] = [];

        // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the stand-in server action only resolves
        const saveAttachments = (ticketId: string, refs: readonly string[]) => {
          saves.push([ticketId, refs]);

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
          "The upload endpoint answered 418 without a puppy error body. Check that the url points at the puppy router."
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
        expect(log.inputs).toStrictEqual([
          { ticketId: "t-2" },
          { ticketId: "t-2" },
        ]);
        expect(log.captions.map(String).toSorted()).toStrictEqual([
          "first caption",
          "null",
        ]);
      })
  );

  it.live("aborts the uploads in flight when the form unmounts", () =>
    Effect.gen(function* unmountMidUpload() {
      yield* server.reset;
      yield* server.fault(0, true);

      const { container, unmount } = yield* mount(
        <TicketAttachments
          ticketId="t-3"
          // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the stand-in server action only resolves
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
      yield* Effect.repeat(server.log, {
        until: (current) => current.puts === 1,
      }).pipe(Effect.timeout("5 seconds"), Effect.orDie);
      unmount();

      const log = yield* Effect.repeat(server.log, {
        until: (current) => current.abortedPuts === 1,
      }).pipe(Effect.timeout("5 seconds"), Effect.orDie);

      expect([log.puts, log.abortedPuts]).toStrictEqual([1, 1]);
    })
  );
});

describe("useUploader", () => {
  it.live("keeps command identities across renders", () =>
    Effect.gen(function* stableCommands() {
      const upload = createClient<UploadRouter>();
      const renders: (readonly unknown[])[] = [];
      const counts: number[] = [];
      const adds: ((files: Iterable<File>) => void)[] = [];

      const Probe = () => {
        const uploader = useUploader(upload.avatar);

        counts.push(uploader.files.length);
        adds.push(uploader.add);
        renders.push([
          uploader.add,
          uploader.cancel,
          uploader.clearRejections,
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
