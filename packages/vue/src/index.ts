import * as Effect from "effect/Effect";
import type { Uploader, UploaderSnapshot } from "puppy/client";
import type { DropzoneOptions, DropzoneUploader } from "puppy/dom";
import { createDropzone, openPicker, paste } from "puppy/dom";
import type { MaybeRefOrGetter } from "vue";
import {
  computed,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  reactive,
  shallowRef,
  toRaw,
  toHandlers,
  toRef,
  toValue,
} from "vue";

type Commands =
  | "add"
  | "cancel"
  | "clearRejections"
  | "dismissRejection"
  | "remove"
  | "reset"
  | "retry"
  | "setMeta"
  | "upload";

export type VueUploader<Result, Meta, Data> = UploaderSnapshot<
  Result,
  Meta,
  Data
> &
  Pick<Uploader<Result, Meta, Data>, Commands>;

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

export interface VueDropzoneOptions extends Omit<DropzoneOptions, "signal"> {
  readonly paste?: boolean;
}

const stores = new WeakMap<object, DropzoneUploader>();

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
    progress: toRef(() => snapshot.value.progress),
    refs: toRef(() => snapshot.value.refs),
    rejections: toRef(() => snapshot.value.rejections),
    remove: store.remove,
    reset: store.reset,
    retry: store.retry,
    setMeta: store.setMeta,
    status: toRef(() => snapshot.value.status),
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands Effect.runPromise's Promise to the caller
    upload: () =>
      Effect.runPromise(
        Effect.tryPromise(store.upload).pipe(
          Effect.catchCause(() => Effect.never)
        )
      ),
  });

  stores.set(toRaw(uploader), store);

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

export const useDropzone = <Result, Meta, Data>(
  uploader: VueUploader<Result, Meta, Data>,
  options: VueDropzoneOptions = {}
) => {
  const store = stores.get(toRaw(uploader));

  if (store === undefined) {
    throw new TypeError(
      "useDropzone takes the uploader that useUploader returned. Pass that object itself, not a copy or a destructured part."
    );
  }

  const picking = new AbortController();
  const zone = createDropzone(store, { ...options, signal: picking.signal });
  const snapshot = shallowRef(zone.getSnapshot());
  const cleanups: (() => void)[] = [];
  const listeners = toHandlers(zone.root);

  const sync = () => {
    snapshot.value = zone.getSnapshot();
  };

  onMounted(() => {
    sync();
    cleanups.push(zone.subscribe(sync));

    if (options.paste === true) {
      cleanups.push(paste(document, store));
    }
  });

  onBeforeUnmount(() => {
    picking.abort();

    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
  });

  return {
    inputProps: computed(() => ({
      ...snapshot.value.input,
      onChange: zone.input.change,
    })),
    isDragging: computed(() => snapshot.value.state === "dragging"),
    open: () => {
      openPicker(store, { signal: picking.signal });
    },
    rootProps: computed(() => ({ ...snapshot.value.root, ...listeners })),
  };
};
