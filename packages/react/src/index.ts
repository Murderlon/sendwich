import * as Predicate from "effect/Predicate";
import type { BoundUploader, Uploader, UploaderOptions } from "puppy/client";
import { createDropzone } from "puppy/dom";
import type {
  DropHandlers,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  PickHandlers,
} from "puppy/dom";
import {
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

interface UploaderSource<Result, Meta, Options extends readonly unknown[]> {
  readonly uploader: (...options: Options) => Uploader<Result, Meta>;
}

type InputValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly InputValue[]
  | { readonly [key: string]: InputValue };

type InputGetter = () => InputValue;

type LiveOptions<Result, Meta> = UploaderOptions<Result, Meta, InputValue>;

const isGetter = (input: InputValue | InputGetter): input is InputGetter =>
  Predicate.isFunction(input);

const liveOf = <Result, Meta>([given]: readonly unknown[]) =>
  // SAFETY: every handle's uploader options object has the LiveOptions fields with these types, and the binding reads nothing else from it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handle's option type lives in its generic parameters, so no runtime check can name it
  given as LiveOptions<Result, Meta> | undefined;

const lazyUploader = <Result, Meta, Options extends readonly unknown[]>(
  handle: UploaderSource<Result, Meta, Options>,
  latest: { readonly current: LiveOptions<Result, Meta> | undefined }
): Omit<Uploader<Result, Meta>, "destroy"> => {
  let uploader: Uploader<Result, Meta> | null = null;
  let destroyed = false;
  let unmounted = false;
  let subscribers = 0;

  const read = () => latest.current ?? {};

  const build = () => {
    const options: LiveOptions<Result, Meta> = {
      ...read(),
      input: () => {
        const { input } = read();

        return isGetter(input) ? input() : input;
      },
      onBeforeAdd: (file) => read().onBeforeAdd?.(file) ?? file,
      onBeforeUpload: (batch): false | undefined | Promise<false | undefined> =>
        read().onBeforeUpload?.(batch),
      onFileComplete: (file) => {
        read().onFileComplete?.(file);
      },
    };

    const { meta } = read();

    const args: readonly unknown[] = [
      meta === undefined
        ? options
        : { ...options, meta: (file: File) => (read().meta ?? meta)(file) },
    ];

    destroyed = false;
    // SAFETY: options is the caller's own uploader options with input swapped for a getter and the hooks for forwarders of the same signature, which every handle's uploader accepts.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handle's option type lives in its generic parameters, so no runtime value can carry it
    uploader = handle.uploader(...(args as Options));

    return uploader;
  };

  const destroyUnmounted = () => {
    if (unmounted && uploader !== null && !destroyed) {
      destroyed = true;
      uploader.destroy();
    }
  };

  const live = () => {
    destroyUnmounted();

    return uploader ?? build();
  };

  return {
    add: (files) => {
      live().add(files);
    },
    cancel: (id) => {
      live().cancel(id);
    },
    dismissRejection: (id) => {
      live().dismissRejection(id);
    },
    getSnapshot: () => (uploader ?? build()).getSnapshot(),
    remove: (id) => {
      live().remove(id);
    },
    reset: () => {
      live().reset();
    },
    retry: (id) => {
      live().retry(id);
    },
    setMeta: (id, meta) => {
      live().setMeta(id, meta);
    },
    subscribe: (listener) => {
      unmounted = false;

      const stop = (
        uploader === null || destroyed ? build() : uploader
      ).subscribe(listener);

      subscribers += 1;

      return () => {
        stop();
        subscribers -= 1;

        if (subscribers === 0) {
          unmounted = true;
          queueMicrotask(destroyUnmounted);
        }
      };
    },
    upload: () => live().upload(),
  };
};

export const useUploader = <Result, Meta, Options extends readonly unknown[]>(
  handle: UploaderSource<Result, Meta, Options>,
  ...options: Options
): BoundUploader<Result, Meta> => {
  const latest = useRef(liveOf<Result, Meta>(options));
  const [uploader] = useState(() => lazyUploader(handle, latest));

  useInsertionEffect(() => {
    latest.current = liveOf<Result, Meta>(options);
  });

  const snapshot = useSyncExternalStore(
    uploader.subscribe,
    uploader.getSnapshot,
    uploader.getSnapshot
  );

  return useMemo(() => ({ ...snapshot, ...uploader }), [snapshot, uploader]);
};

export interface ReactDropzone {
  readonly rootProps: DropzoneSnapshot["root"] & {
    readonly onDragEnter: DropHandlers["dragenter"];
    readonly onDragOver: DropHandlers["dragover"];
    readonly onDragLeave: DropHandlers["dragleave"];
    readonly onDrop: DropHandlers["drop"];
    readonly onClick: PickHandlers["click"];
    readonly onKeyDown: PickHandlers["keydown"];
    readonly onKeyUp: PickHandlers["keyup"];
    readonly onPaste: Dropzone["paste"];
  };
  readonly inputProps: DropzoneSnapshot["input"] & {
    readonly onChange: Dropzone["input"]["change"];
  };
  readonly isDragging: boolean;
  readonly open: () => void;
}

export const useDropzone = (
  uploader: DropzoneUploader,
  options: DropzoneOptions = {}
): ReactDropzone => {
  const { add, getSnapshot, subscribe } = uploader;
  const latest = useRef(options);

  latest.current = options;

  const zone = useMemo(
    () =>
      createDropzone(
        { add, getSnapshot, subscribe },
        {
          get disabled() {
            return latest.current.disabled === true;
          },
          get noClick() {
            return latest.current.noClick === true;
          },
          get paste() {
            return latest.current.paste === true;
          },
          get required() {
            return latest.current.required === true;
          },
        }
      ),
    [add, getSnapshot, subscribe]
  );

  const { input, root, state } = useSyncExternalStore(
    zone.subscribe,
    zone.getSnapshot,
    zone.getSnapshot
  );

  return {
    inputProps: { ...input, onChange: zone.input.change },
    isDragging: state === "dragging",
    open: zone.open,
    rootProps: {
      ...root,
      onClick: zone.pick.click,
      onDragEnter: zone.root.dragenter,
      onDragLeave: zone.root.dragleave,
      onDragOver: zone.root.dragover,
      onDrop: zone.root.drop,
      onKeyDown: zone.pick.keydown,
      onKeyUp: zone.pick.keyup,
      onPaste: zone.paste,
    },
  };
};
