import * as Effect from "effect/Effect";
import type { Uploader } from "puppy/client";

import { droppedFiles } from "./drop.js";

export type DropState = "idle" | "dragging" | "disabled";

export interface DropzoneOptions {
  readonly noClick?: boolean;
  readonly disabled?: boolean;
  readonly required?: boolean;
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
  readonly tabIndex: -1;
  readonly style: typeof visuallyHidden;
}

export interface DropzoneSnapshot {
  readonly state: DropState;
  readonly root: RootAttributes;
  readonly input: InputAttributes;
}

export interface RootHandlers {
  readonly dragenter: (event: DragEvent) => void;
  readonly dragover: (event: DragEvent) => void;
  readonly dragleave: (event: DragEvent) => void;
  readonly drop: (event: DragEvent) => void;
  readonly click?: () => void;
  readonly keydown?: (event: KeyboardEvent) => void;
}

export interface Dropzone {
  readonly getSnapshot: () => DropzoneSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly root: RootHandlers;
  readonly input: { readonly change: (event: Event) => void };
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

export const openPicker = (uploader: DropzoneUploader) => {
  const { accept, multiple } = pickerOf(uploader);
  const picker = document.createElement("input");

  picker.type = "file";
  picker.accept = accept;
  picker.multiple = multiple;
  picker.addEventListener(
    "change",
    () => {
      uploader.add([...(picker.files ?? [])]);
    },
    { once: true }
  );
  picker.click();
};

const transferOf = (event: DragEvent) =>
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
    dragenter: (event: DragEvent) => {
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
    dragover: (event: DragEvent) => {
      const transfer = transferOf(event);

      if (!disabled && transfer !== null) {
        event.preventDefault();
        transfer.dropEffect = "copy";
      }
    },
    drop: (event: DragEvent) => {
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

  const pick = {
    click: () => {
      if (!disabled) {
        openPicker(uploader);
      }
    },
    keydown: (event: KeyboardEvent) => {
      if (
        !disabled &&
        event.target === event.currentTarget &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.preventDefault();
        openPicker(uploader);
      }
    },
  };

  return {
    getSnapshot,
    input: {
      change: (event) => {
        const { target } = event;

        if (target instanceof HTMLInputElement) {
          uploader.add([...(target.files ?? [])]);
          target.value = "";
        }
      },
    },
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
