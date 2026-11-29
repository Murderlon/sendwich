import {
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { BoundUploader, Uploader } from "sendwich/client";
import { createDropzone } from "sendwich/dom";
import type {
  DropHandlers,
  Dropzone,
  DropzoneOptions,
  DropzoneSnapshot,
  DropzoneUploader,
  PickHandlers,
} from "sendwich/dom";

interface UploaderSource<Result, Meta, Options extends readonly unknown[]> {
  readonly uploader: (...options: Options) => Uploader<Result, Meta>;
}

type ObjectOptions<Options extends readonly unknown[]> = {
  readonly [Index in keyof Options]: Exclude<
    Options[Index],
    (...options: never) => void
  >;
};

const lazyUploader = <Result, Meta, Options extends readonly unknown[]>(
  handle: UploaderSource<Result, Meta, Options>,
  latest: { readonly current: unknown }
): Omit<Uploader<Result, Meta>, "destroy"> => {
  let uploader: Uploader<Result, Meta> | null = null;
  let destroyed = false;
  let unmounted = false;
  let subscribers = 0;

  const build = () => {
    const args: readonly unknown[] = [() => latest.current ?? {}];

    destroyed = false;
    // SAFETY: args holds a getter for the caller's own uploader options, which every handle's uploader accepts in place of the options.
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
    pause: (id) => {
      live().pause(id);
    },
    remove: (id) => {
      live().remove(id);
    },
    reset: () => {
      live().reset();
    },
    resume: (id) => {
      live().resume(id);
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
  ...options: ObjectOptions<Options>
): BoundUploader<Result, Meta> => {
  const latest = useRef<unknown>(options[0]);
  const [uploader] = useState(() => lazyUploader(handle, latest));

  useInsertionEffect(() => {
    [latest.current] = options;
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
