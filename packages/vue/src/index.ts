import type { BoundUploader, Uploader } from "puppy/client";
import type {
  DropHandlers,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  PickHandlers,
} from "puppy/dom";
import { createDropzone } from "puppy/dom";
import type { MaybeRefOrGetter } from "vue";
import {
  computed,
  customRef,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  reactive,
  shallowRef,
  toRef,
  toValue,
} from "vue";

type InputOf<Options> = Options extends { readonly input?: infer Input }
  ? Exclude<Input, (...input: never) => void>
  : never;

export type VueUploaderOptions<Options> = {
  readonly [Key in keyof Options]: Key extends "input"
    ? MaybeRefOrGetter<InputOf<Options>>
    : Options[Key] | undefined;
};

type VueArguments<Arguments extends readonly unknown[]> = {
  readonly [Index in keyof Arguments]: VueUploaderOptions<
    Exclude<Arguments[Index], (...options: never) => void>
  >;
};

export type VueDropzoneOptions = {
  readonly [Key in keyof DropzoneOptions]?: MaybeRefOrGetter<
    boolean | undefined
  >;
};

export interface VueDropzone {
  readonly rootProps: DropzoneSnapshot["root"] & {
    readonly onClick: PickHandlers["click"];
    readonly onDragenter: DropHandlers["dragenter"];
    readonly onDragleave: DropHandlers["dragleave"];
    readonly onDragover: DropHandlers["dragover"];
    readonly onDrop: DropHandlers["drop"];
    readonly onKeydown: PickHandlers["keydown"];
    readonly onKeyup: PickHandlers["keyup"];
    readonly onPaste: Dropzone["paste"];
  };
  readonly inputProps: DropzoneSnapshot["input"] & {
    readonly onChange: Dropzone["input"]["change"];
  };
  readonly isDragging: boolean;
  readonly open: () => void;
}

export function useUploader<Arguments extends readonly unknown[], Result, Meta>(
  handle: {
    readonly uploader: (...options: Arguments) => Uploader<Result, Meta>;
  },
  ...options: VueArguments<Arguments>
): BoundUploader<Result, Meta>;

export function useUploader<Input>(
  handle: {
    readonly uploader: (options: {
      readonly input: () => Input | undefined;
    }) => Uploader<unknown, unknown>;
  },
  options: { readonly input?: MaybeRefOrGetter<Input> } = {}
): BoundUploader<unknown, unknown> {
  const store = handle.uploader({
    ...options,
    input: () => toValue(options.input),
  });

  const snapshot = shallowRef(store.getSnapshot());

  const uploader = reactive({
    accept: toRef(() => snapshot.value.accept),
    add: store.add,
    cancel: store.cancel,
    dismissRejection: store.dismissRejection,
    failed: toRef(() => snapshot.value.failed),
    files: toRef(() => snapshot.value.files),
    getSnapshot: store.getSnapshot,
    maxFiles: toRef(() => snapshot.value.maxFiles),
    pause: store.pause,
    progress: toRef(() => snapshot.value.progress),
    rejections: toRef(() => snapshot.value.rejections),
    remove: store.remove,
    reset: store.reset,
    resumable: toRef(() => snapshot.value.resumable),
    resume: store.resume,
    retry: store.retry,
    setMeta: store.setMeta,
    status: toRef(() => snapshot.value.status),
    subscribe: store.subscribe,
    upload: store.upload,
  });

  onMounted(() => {
    snapshot.value = store.getSnapshot();
    store.subscribe((next) => {
      snapshot.value = next;
    });
  });

  onUnmounted(() => {
    store.destroy();
  });

  return uploader;
}

export const useDropzone = (
  uploader: DropzoneUploader,
  options: VueDropzoneOptions = {}
): VueDropzone => {
  const zone = createDropzone(uploader, {
    get disabled() {
      return toValue(options.disabled) === true;
    },
    get noClick() {
      return toValue(options.noClick) === true;
    },
    get paste() {
      return toValue(options.paste) === true;
    },
    get required() {
      return toValue(options.required) === true;
    },
  });

  let stop: (() => void) | null = null;

  const snapshot = customRef((track, trigger) => {
    onMounted(() => {
      trigger();
      stop = zone.subscribe(trigger);
    });

    return {
      get: () => {
        track();

        return zone.getSnapshot();
      },
      set: trigger,
    };
  });

  const handlers = {
    onClick: zone.pick.click,
    onDragenter: zone.root.dragenter,
    onDragleave: zone.root.dragleave,
    onDragover: zone.root.dragover,
    onDrop: zone.root.drop,
    onKeydown: zone.pick.keydown,
    onKeyup: zone.pick.keyup,
    onPaste: zone.paste,
  };

  onBeforeUnmount(() => {
    stop?.();
  });

  return reactive({
    inputProps: computed(() => ({
      ...snapshot.value.input,
      onChange: zone.input.change,
    })),
    isDragging: computed(() => snapshot.value.state === "dragging"),
    open: zone.open,
    rootProps: computed(() => ({ ...snapshot.value.root, ...handlers })),
  });
};
