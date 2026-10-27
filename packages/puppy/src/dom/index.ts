import type {
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
} from "./controller.js";
import { createDropzone, pasteInto } from "./controller.js";

export type {
  ChangeEventLike,
  DragEventLike,
  DropHandlers,
  DropState,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  InputAttributes,
  KeyEventLike,
  PasteEventLike,
  PickHandlers,
  PickerOptions,
  RootAttributes,
} from "./controller.js";

export { createDropzone, openPicker } from "./controller.js";

const restorer = (element: Element, names: readonly string[]) => {
  const saved = names.map(
    (name) => [name, element.getAttribute(name)] as const
  );

  return () => {
    for (const [name, value] of saved) {
      if (element.getAttribute(name) === value) {
        continue;
      }

      if (value === null) {
        element.removeAttribute(name);
      } else {
        element.setAttribute(name, value);
      }
    }
  };
};

const rendered = (
  zone: { readonly getSnapshot: () => DropzoneSnapshot },
  render: (snapshot: DropzoneSnapshot) => void
) => {
  let last: DropzoneSnapshot | null = null;

  return () => {
    const snapshot = zone.getSnapshot();

    if (snapshot !== last) {
      last = snapshot;
      render(snapshot);
    }
  };
};

export const dropzone = (
  element: HTMLElement,
  uploader: DropzoneUploader,
  {
    paste: pastes = false,
    ...options
  }: Omit<DropzoneOptions, "required"> & { readonly paste?: boolean } = {}
) => {
  const restore = restorer(element, ["role", "tabindex", "data-state"]);
  const listening = new AbortController();
  const on = { signal: listening.signal };
  const zone = createDropzone(uploader, options);

  element.addEventListener("dragenter", zone.root.dragenter, on);
  element.addEventListener("dragover", zone.root.dragover, on);
  element.addEventListener("dragleave", zone.root.dragleave, on);
  element.addEventListener("drop", zone.root.drop, on);

  if (options.noClick !== true) {
    element.addEventListener("click", zone.pick.click, on);
    element.addEventListener("keydown", zone.pick.keydown, on);
    element.addEventListener("keyup", zone.pick.keyup, on);
    element.setAttribute("role", "button");
    element.tabIndex = 0;
  }

  if (pastes) {
    document.addEventListener("paste", zone.paste, on);
  }

  const render = rendered(zone, ({ root }) => {
    element.dataset.state = root["data-state"];
  });

  render();
  const stop = zone.subscribe(render);

  return () => {
    listening.abort();
    stop();
    restore();
  };
};

export const fileInput = (
  element: HTMLInputElement,
  uploader: DropzoneUploader,
  options: Pick<DropzoneOptions, "disabled" | "required"> = {}
) => {
  const restore = restorer(element, [
    "type",
    "accept",
    "multiple",
    "required",
    "disabled",
    "tabindex",
    "style",
  ]);

  const zone = createDropzone(uploader, options);
  const listening = new AbortController();

  element.addEventListener("change", zone.input.change, {
    signal: listening.signal,
  });

  const render = rendered(zone, ({ input }) => {
    element.type = input.type;
    element.accept = input.accept;
    element.multiple = input.multiple;
    element.required = input.required;
    element.disabled = input.disabled;
    element.tabIndex = input.tabIndex;
    Object.assign(element.style, input.style);
  });

  render();
  const stop = zone.subscribe(render);

  return () => {
    listening.abort();
    stop();
    restore();
  };
};

export const paste = (
  target: Document | HTMLElement,
  uploader: Pick<DropzoneUploader, "add">
) => {
  const pasted = pasteInto(uploader);

  const onPaste = (event: Event) => {
    if (event instanceof ClipboardEvent) {
      pasted(event);
    }
  };

  target.addEventListener("paste", onPaste);

  return () => {
    target.removeEventListener("paste", onPaste);
  };
};
