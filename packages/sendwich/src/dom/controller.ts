import * as Effect from "effect/Effect";
import type { DroppedFile, Uploader } from "sendwich/client";

import { droppedFiles } from "./drop.js";

export type DropState = "idle" | "dragging" | "disabled";

export interface DropzoneOptions {
  readonly noClick?: boolean;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly paste?: boolean;
}

export interface DropzoneUploader extends Pick<
  Uploader<unknown, unknown>,
  "getSnapshot" | "subscribe"
> {
  readonly add: (files: Iterable<File | DroppedFile>) => void;
}

const visuallyHidden = {
  border: "0",
  clip: "rect(0 0 0 0)",
  height: "1px",
  margin: "-1px",
  overflow: "hidden",
  padding: "0",
  position: "absolute",
  whiteSpace: "nowrap",
  width: "1px",
} as const;

export type RootAttributes =
  | { readonly "data-state": DropState }
  | { readonly "data-state": DropState; readonly tabIndex: 0 }
  | {
      readonly "data-state": DropState;
      readonly role: "button";
      readonly tabIndex: 0;
    };

export interface InputAttributes {
  readonly type: "file";
  readonly accept: string;
  readonly multiple: boolean;
  readonly required: boolean;
  readonly disabled: boolean;
  readonly tabIndex: -1;
  readonly style: typeof visuallyHidden;
}

export interface DropzoneSnapshot {
  readonly state: DropState;
  readonly root: RootAttributes;
  readonly input: InputAttributes;
}

export interface DragEventLike {
  readonly dataTransfer: DataTransfer | null;
  readonly preventDefault: () => void;
}

export interface KeyEventLike {
  readonly key: string;
  readonly target: EventTarget | null;
  readonly currentTarget: EventTarget | null;
  readonly preventDefault: () => void;
}

export interface ClickEventLike {
  readonly target: EventTarget | null;
  readonly currentTarget: EventTarget | null;
}

export interface ChangeEventLike {
  readonly target: EventTarget | null;
}

export interface PasteEventLike {
  readonly clipboardData: DataTransfer | null;
  readonly defaultPrevented: boolean;
  readonly preventDefault: () => void;
}

export interface DropHandlers {
  readonly dragenter: (event: DragEventLike) => void;
  readonly dragover: (event: DragEventLike) => void;
  readonly dragleave: (event: DragEventLike) => void;
  readonly drop: (event: DragEventLike) => void;
}

export interface PickHandlers {
  readonly click: (event?: ClickEventLike) => void;
  readonly keydown: (event: KeyEventLike) => void;
  readonly keyup: (event: KeyEventLike) => void;
}

export interface Dropzone {
  readonly getSnapshot: () => DropzoneSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly root: DropHandlers;
  readonly pick: PickHandlers;
  readonly input: { readonly change: (event: ChangeEventLike) => void };
  readonly paste: (event: PasteEventLike) => void;
  readonly open: () => void;
}

export interface PickerOptions {
  readonly signal?: AbortSignal;
}

const pickerOf = (uploader: DropzoneUploader) => {
  const { accept, maxFiles } = uploader.getSnapshot();

  return { accept: accept.join(","), multiple: maxFiles !== 1 };
};

export const openPicker = (
  uploader: DropzoneUploader,
  { signal }: PickerOptions = {}
) => {
  if (signal?.aborted === true) {
    return;
  }

  const { accept, multiple } = pickerOf(uploader);
  const picker = document.createElement("input");
  const open = new AbortController();
  const on = { signal: open.signal };

  const close = () => {
    open.abort();
    picker.remove();
  };

  picker.type = "file";
  picker.accept = accept;
  picker.multiple = multiple;
  picker.tabIndex = -1;
  Object.assign(picker.style, visuallyHidden);
  picker.addEventListener(
    "change",
    () => {
      close();
      uploader.add([...(picker.files ?? [])]);
    },
    on
  );
  picker.addEventListener("cancel", close, on);
  picker.addEventListener(
    "click",
    (event) => {
      event.stopPropagation();
    },
    on
  );
  signal?.addEventListener("abort", close, on);
  document.body.append(picker);
  picker.click();
};

export const pasteInto =
  (uploader: Pick<DropzoneUploader, "add">) => (event: PasteEventLike) => {
    const files = [...(event.clipboardData?.files ?? [])];

    if (!event.defaultPrevented && files.length > 0) {
      event.preventDefault();
      uploader.add(files);
    }
  };

const controls =
  "a[href], button, input, label, select, summary, textarea, [role=button]";

const fromControl = (event: ClickEventLike | undefined) => {
  const target = event?.target;
  const currentTarget = event?.currentTarget;
  const control = target instanceof Element ? target.closest(controls) : null;

  return (
    control !== null &&
    control !== currentTarget &&
    currentTarget instanceof Node &&
    currentTarget.contains(control)
  );
};

const transferOf = (event: DragEventLike) =>
  event.dataTransfer?.types.includes("Files") === true
    ? event.dataTransfer
    : null;

const rootOf = (
  state: DropState,
  noClick: boolean,
  focusable: boolean
): RootAttributes => {
  if (!noClick) {
    return { "data-state": state, role: "button", tabIndex: 0 };
  }

  return focusable
    ? { "data-state": state, tabIndex: 0 }
    : { "data-state": state };
};

export const createDropzone = (
  uploader: DropzoneUploader,
  options: DropzoneOptions = {}
): Dropzone => {
  const disabled = () => options.disabled === true;
  const clickable = () => !disabled() && options.noClick !== true;
  const listeners = new Set<() => void>();
  let depth = 0;
  let last: DropzoneSnapshot | null = null;

  const drag = (next: number) => {
    const changed = next > 0 !== depth > 0;

    depth = next;

    if (changed) {
      for (const listener of listeners) {
        listener();
      }
    }
  };

  const stateOf = (): DropState => {
    if (disabled()) {
      return "disabled";
    }

    return depth > 0 ? "dragging" : "idle";
  };

  const getSnapshot = () => {
    const { accept, multiple } = pickerOf(uploader);
    const state = stateOf();
    const noClick = options.noClick === true;
    const focusable = !noClick || options.paste === true;

    const required =
      options.required === true && uploader.getSnapshot().files.length === 0;

    if (
      last?.state === state &&
      "role" in last.root === !noClick &&
      "tabIndex" in last.root === focusable &&
      last.input.accept === accept &&
      last.input.multiple === multiple &&
      last.input.required === required
    ) {
      return last;
    }

    last = {
      input: {
        accept,
        disabled: disabled(),
        multiple,
        required,
        style: visuallyHidden,
        tabIndex: -1,
        type: "file",
      },
      root: rootOf(state, noClick, focusable),
      state,
    };

    return last;
  };

  const root = {
    dragenter: (event: DragEventLike) => {
      if (!disabled() && transferOf(event) !== null) {
        event.preventDefault();
        drag(depth + 1);
      }
    },
    dragleave: () => {
      if (depth > 0) {
        drag(depth - 1);
      }
    },
    dragover: (event: DragEventLike) => {
      const transfer = transferOf(event);

      if (!disabled() && transfer !== null) {
        event.preventDefault();
        transfer.dropEffect = "copy";
      }
    },
    drop: (event: DragEventLike) => {
      const transfer = transferOf(event);

      if (disabled() || transfer === null) {
        return;
      }

      event.preventDefault();
      drag(0);
      Effect.runFork(
        Effect.map(droppedFiles(transfer), (files) => {
          uploader.add(files);
        })
      );
    },
  };

  let pickers = new AbortController();
  let spacePressed = false;

  const own = (event: KeyEventLike) =>
    clickable() && event.target === event.currentTarget;

  const picked: DropzoneUploader = {
    ...uploader,
    add: (files) => {
      if (!disabled()) {
        uploader.add(files);
      }
    },
  };

  const open = () => {
    if (!disabled()) {
      openPicker(picked, { signal: pickers.signal });
    }
  };

  const pick: PickHandlers = {
    click: (event) => {
      if (clickable() && !fromControl(event)) {
        open();
      }
    },
    keydown: (event) => {
      if (own(event) && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        spacePressed = event.key === " ";

        if (event.key === "Enter") {
          open();
        }
      }
    },
    keyup: (event) => {
      if (event.key === " " && spacePressed) {
        spacePressed = false;

        if (own(event)) {
          open();
        }
      }
    },
  };

  const pasted = pasteInto(uploader);

  return {
    getSnapshot,
    input: {
      change: ({ target }) => {
        if (target instanceof HTMLInputElement) {
          if (!disabled()) {
            uploader.add([...(target.files ?? [])]);
          }

          target.value = "";
        }
      },
    },
    open,
    paste: (event) => {
      if (!disabled() && options.paste === true) {
        pasted(event);
      }
    },
    pick,
    root,
    subscribe: (listener) => {
      if (pickers.signal.aborted) {
        pickers = new AbortController();
      }

      const subscription = () => {
        listener();
      };

      listeners.add(subscription);
      const stop = uploader.subscribe(listener);

      return () => {
        listeners.delete(subscription);
        stop();

        if (listeners.size === 0) {
          pickers.abort();
        }
      };
    },
  };
};
