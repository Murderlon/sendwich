import type { Uploader, UploaderSnapshot } from "puppy/client";
import type { DropzoneOptions, DropzoneUploader } from "puppy/dom";
import { createDropzone } from "puppy/dom";
import type { MaybeRefOrGetter } from "vue";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  reactive,
  shallowRef,
  toHandlers,
  toRef,
  toValue,
} from "vue";

export type VueUploader<Result, Meta, Data> = UploaderSnapshot<
  Result,
  Meta,
  Data
> &
  Omit<Uploader<Result, Meta, Data>, "destroy">;

type InputOf<Options> = Options extends { readonly input?: infer Input }
  ? Exclude<Input, (...input: never) => void>
  : never;

export type VueUploaderOptions<Options> = {
  readonly [Key in keyof Options]: Key extends "input"
    ? MaybeRefOrGetter<InputOf<Options>>
    : Options[Key] | undefined;
};

type VueArguments<Arguments extends readonly unknown[]> = {
  readonly [Index in keyof Arguments]: VueUploaderOptions<Arguments[Index]>;
};

export interface VueDropzoneOptions extends DropzoneOptions {
  readonly paste?: boolean;
}

export function useUploader<
  Arguments extends readonly unknown[],
  Result,
  Meta,
  Data,
>(
  route: {
    readonly uploader: (...options: Arguments) => Uploader<Result, Meta, Data>;
  },
  ...options: VueArguments<Arguments>
): VueUploader<Result, Meta, Data>;

export function useUploader<Input>(
  route: {
    readonly uploader: (options: {
      readonly input: () => Input | undefined;
    }) => Uploader<unknown, unknown, unknown>;
  },
  options: { readonly input?: MaybeRefOrGetter<Input> } = {}
): VueUploader<unknown, unknown, unknown> {
  const store = route.uploader({
    ...options,
    input: () => toValue(options.input),
  });

  const snapshot = shallowRef(store.getSnapshot());

  const uploader = reactive({
    add: store.add,
    cancel: store.cancel,
    clearRejections: store.clearRejections,
    config: toRef(() => snapshot.value.config),
    dismissRejection: store.dismissRejection,
    error: toRef(() => snapshot.value.error),
    files: toRef(() => snapshot.value.files),
    getSnapshot: store.getSnapshot,
    progress: toRef(() => snapshot.value.progress),
    refs: toRef(() => snapshot.value.refs),
    rejections: toRef(() => snapshot.value.rejections),
    remove: store.remove,
    reset: store.reset,
    retry: store.retry,
    setMeta: store.setMeta,
    sourceAccept: store.sourceAccept,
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
) => {
  const zone = createDropzone(uploader, options);
  const snapshot = shallowRef(zone.getSnapshot());

  const listeners = toHandlers(
    options.noClick === true ? zone.root : { ...zone.root, ...zone.pick }
  );

  let stop: (() => void) | null = null;

  const sync = () => {
    snapshot.value = zone.getSnapshot();
  };

  onMounted(() => {
    sync();
    stop = zone.subscribe(sync);

    if (options.paste === true) {
      document.addEventListener("paste", zone.paste);
    }
  });

  onBeforeUnmount(() => {
    stop?.();
    document.removeEventListener("paste", zone.paste);
  });

  return {
    inputProps: computed(() => ({
      ...snapshot.value.input,
      onChange: zone.input.change,
    })),
    isDragging: computed(() => snapshot.value.state === "dragging"),
    open: zone.open,
    rootProps: computed(() => ({ ...snapshot.value.root, ...listeners })),
  };
};
