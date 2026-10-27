import * as Effect from "effect/Effect";
import type { Uploader } from "puppy/client";

import { droppedFiles } from "./drop.js";

export type DropState = "idle" | "dragging" | "disabled";

export interface DropzoneOptions {
  readonly noClick?: boolean;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly signal?: AbortSignal;
}

export type DropzoneUploader = Pick<
  Uploader<unknown, unknown, unknown>,
  "add" | "getSnapshot" | "sourceAccept" | "subscribe"
>;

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

export interface ChangeEventLike {
  readonly target: EventTarget | null;
}

export interface RootHandlers {
  readonly dragenter: (event: DragEventLike) => void;
  readonly dragover: (event: DragEventLike) => void;
  readonly dragleave: (event: DragEventLike) => void;
  readonly drop: (event: DragEventLike) => void;
  readonly click?: () => void;
  readonly keydown?: (event: KeyEventLike) => void;
  readonly keyup?: (event: KeyEventLike) => void;
}

export interface Dropzone {
  readonly getSnapshot: () => DropzoneSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly root: RootHandlers;
  readonly input: { readonly change: (event: ChangeEventLike) => void };
  readonly open: () => void;
}

export interface PickerOptions {
  readonly signal?: AbortSignal;
}

const pickerOf = (uploader: DropzoneUploader) => {
  const { config } = uploader.getSnapshot();

  return {
    accept: (
      uploader.sourceAccept ??
      config?.accept.map(({ pattern }) => pattern) ??
      []
    ).join(","),
    multiple: config?.maxFiles !== 1,
  };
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

const transferOf = (event: DragEventLike) =>
  event.dataTransfer?.types.includes("Files") === true
    ? event.dataTransfer
    : null;

export const createDropzone = (
  uploader: DropzoneUploader,
  options: DropzoneOptions = {}
): Dropzone => {
  const disabled = options.disabled === true;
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
    if (disabled) {
      return "disabled";
    }

    return depth > 0 ? "dragging" : "idle";
  };

  const getSnapshot = () => {
    const { accept, multiple } = pickerOf(uploader);
    const state = stateOf();

    const required =
      options.required === true && uploader.getSnapshot().files.length === 0;

    if (
      last?.state === state &&
      last.input.accept === accept &&
      last.input.multiple === multiple &&
      last.input.required === required
    ) {
      return last;
    }

    last = {
      input: {
        accept,
        disabled,
        multiple,
        required,
        style: visuallyHidden,
        tabIndex: -1,
        type: "file",
      },
      root:
        options.noClick === true
          ? { "data-state": state }
          : { "data-state": state, role: "button", tabIndex: 0 },
      state,
    };

    return last;
  };

  const drop = {
    dragenter: (event: DragEventLike) => {
      if (!disabled && transferOf(event) !== null) {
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

      if (!disabled && transfer !== null) {
        event.preventDefault();
        transfer.dropEffect = "copy";
      }
    },
    drop: (event: DragEventLike) => {
      const transfer = transferOf(event);

      if (disabled || transfer === null) {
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

  let spacePressed = false;

  const own = (event: KeyEventLike) =>
    !disabled && event.target === event.currentTarget;

  const open = () => {
    if (!disabled) {
      openPicker(uploader, options);
    }
  };

  const pick = {
    click: open,
    keydown: (event: KeyEventLike) => {
      if (own(event) && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        spacePressed = event.key === " ";

        if (event.key === "Enter") {
          openPicker(uploader, options);
        }
      }
    },
    keyup: (event: KeyEventLike) => {
      if (event.key === " " && spacePressed) {
        spacePressed = false;

        if (own(event)) {
          openPicker(uploader, options);
        }
      }
    },
  };

  return {
    getSnapshot,
    input: {
      change: ({ target }) => {
        if (target instanceof HTMLInputElement) {
          if (!disabled) {
            uploader.add([...(target.files ?? [])]);
          }

          target.value = "";
        }
      },
    },
    open,
    root: options.noClick === true ? drop : { ...drop, ...pick },
    subscribe: (listener) => {
      listeners.add(listener);
      const stop = uploader.subscribe(listener);

      return () => {
        listeners.delete(listener);
        stop();
      };
    },
  };
};
