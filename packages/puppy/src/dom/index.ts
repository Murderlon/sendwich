import type { Uploader } from "puppy/client";

import type {
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
} from "./controller.js";
import { dropzoneController } from "./controller.js";

export type {
  ChangeEventLike,
  DragEventLike,
  DropState,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  InputAttributes,
  KeyEventLike,
  PickerOptions,
  RootAttributes,
  RootHandlers,
} from "./controller.js";

export { openPicker } from "./controller.js";

export const createDropzone = (
  uploader: DropzoneUploader,
  options: DropzoneOptions = {}
): Dropzone => dropzoneController(uploader, options, {});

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
  options: DropzoneOptions = {}
) => {
  const restore = restorer(element, ["role", "tabindex", "data-state"]);
  const listening = new AbortController();
  const on = { signal: listening.signal };
  const zone = dropzoneController(uploader, options, on);

  const { click, dragenter, dragleave, dragover, drop, keydown, keyup } =
    zone.root;

  element.addEventListener("dragenter", dragenter, on);
  element.addEventListener("dragover", dragover, on);
  element.addEventListener("dragleave", dragleave, on);
  element.addEventListener("drop", drop, on);

  if (click !== undefined && keydown !== undefined && keyup !== undefined) {
    element.addEventListener("click", click, on);
    element.addEventListener("keydown", keydown, on);
    element.addEventListener("keyup", keyup, on);
    element.setAttribute("role", "button");
    element.tabIndex = 0;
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
  uploader: Pick<Uploader<unknown, unknown, unknown>, "add">
) => {
  const onPaste = (event: Event) => {
    const files =
      event instanceof ClipboardEvent
        ? [...(event.clipboardData?.files ?? [])]
        : [];

    if (files.length > 0) {
      event.preventDefault();
      uploader.add(files);
    }
  };

  target.addEventListener("paste", onPaste);

  return () => {
    target.removeEventListener("paste", onPaste);
  };
};
