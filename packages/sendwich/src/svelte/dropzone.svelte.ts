import type {
  ChangeEventLike,
  DropHandlers,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  PickHandlers,
} from "sendwich/dom";
import { createDropzone } from "sendwich/dom";
import { createSubscriber } from "svelte/reactivity";

const cssOf = (style: Readonly<Record<string, string>>) =>
  Object.entries(style)
    .map(
      ([name, value]) =>
        `${name.replaceAll(/[A-Z]/gu, (upper) => `-${upper.toLowerCase()}`)}:${value}`
    )
    .join(";");

export interface SvelteDropzone {
  readonly rootProps: DropzoneSnapshot["root"] & {
    readonly onclick: PickHandlers["click"];
    readonly ondragenter: DropHandlers["dragenter"];
    readonly ondragleave: DropHandlers["dragleave"];
    readonly ondragover: DropHandlers["dragover"];
    readonly ondrop: DropHandlers["drop"];
    readonly onkeydown: PickHandlers["keydown"];
    readonly onkeyup: PickHandlers["keyup"];
    readonly onpaste: Dropzone["paste"];
  };
  readonly inputProps: Omit<DropzoneSnapshot["input"], "style"> & {
    readonly onchange: (event: ChangeEventLike) => void;
    readonly style: string;
  };
  readonly isDragging: boolean;
  readonly open: () => void;
}

export const useDropzone = (
  uploader: DropzoneUploader,
  options: () => DropzoneOptions = () => ({})
): SvelteDropzone => {
  const zone = createDropzone(uploader, {
    get disabled() {
      return options().disabled === true;
    },
    get noClick() {
      return options().noClick === true;
    },
    get paste() {
      return options().paste === true;
    },
    get required() {
      return options().required === true;
    },
  });

  const subscribe = createSubscriber(zone.subscribe);

  const snapshot = () => {
    subscribe();

    return zone.getSnapshot();
  };

  const handlers = {
    onclick: zone.pick.click,
    ondragenter: zone.root.dragenter,
    ondragleave: zone.root.dragleave,
    ondragover: zone.root.dragover,
    ondrop: zone.root.drop,
    onkeydown: zone.pick.keydown,
    onkeyup: zone.pick.keyup,
    onpaste: zone.paste,
  };

  return {
    get inputProps() {
      const { style, ...input } = snapshot().input;

      return { ...input, onchange: zone.input.change, style: cssOf(style) };
    },
    get isDragging() {
      return snapshot().state === "dragging";
    },
    open: zone.open,
    get rootProps() {
      return { ...snapshot().root, ...handlers };
    },
  };
};
