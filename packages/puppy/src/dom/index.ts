import type { Uploader } from "puppy/client";

import type {
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
} from "./controller.js";
import { createDropzone } from "./controller.js";

export type {
  DropState,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  InputAttributes,
  RootAttributes,
  RootHandlers,
} from "./controller.js";

export { createDropzone, openPicker } from "./controller.js";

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
  const zone = createDropzone(uploader, options);
  const listening = new AbortController();
  const on = { signal: listening.signal };
  const { click, dragenter, dragleave, dragover, drop, keydown } = zone.root;

  element.addEventListener("dragenter", dragenter, on);
  element.addEventListener("dragover", dragover, on);
  element.addEventListener("dragleave", dragleave, on);
  element.addEventListener("drop", drop, on);

  if (click !== undefined && keydown !== undefined) {
    element.addEventListener("click", click, on);
    element.addEventListener("keydown", keydown, on);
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
    delete element.dataset.state;

    if (click !== undefined) {
      element.removeAttribute("role");
      element.removeAttribute("tabindex");
    }
  };
};

export const fileInput = (
  element: HTMLInputElement,
  uploader: DropzoneUploader,
  options: Pick<DropzoneOptions, "required"> = {}
) => {
  const zone = createDropzone(uploader, options);
  const listening = new AbortController();
  const style = element.getAttribute("style");

  element.addEventListener("change", zone.input.change, {
    signal: listening.signal,
  });

  const render = rendered(zone, ({ input }) => {
    element.type = input.type;
    element.accept = input.accept;
    element.multiple = input.multiple;
    element.required = input.required;
    element.tabIndex = input.tabIndex;
    Object.assign(element.style, input.style);
  });

  render();
  const stop = zone.subscribe(render);

  return () => {
    listening.abort();
    stop();

    for (const name of ["accept", "multiple", "required", "tabindex"]) {
      element.removeAttribute(name);
    }

    if (style === null) {
      element.removeAttribute("style");
    } else {
      element.setAttribute("style", style);
    }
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
