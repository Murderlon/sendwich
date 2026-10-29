import * as Predicate from "effect/Predicate";
import type {
  BoundUploader,
  RouteConfig,
  Uploader,
  UploaderSnapshot,
  UploadProof,
} from "puppy/client";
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
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

interface RouteHandle<
  Result,
  Meta,
  Proof extends UploadProof,
  Options extends readonly unknown[],
> {
  readonly uploader: (...options: Options) => Uploader<Result, Meta, Proof>;
  readonly config?: RouteConfig;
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

interface LiveOptions {
  readonly config?: RouteConfig;
  readonly input?: InputValue | InputGetter;
  readonly onBeforeAdd?: (file: File) => File | false;
  readonly onBeforeUpload?: (
    batch: never
  ) => false | undefined | Promise<false | undefined>;
  readonly onFileComplete?: (file: never) => void;
  readonly sourceAccept?: readonly string[];
}

const isGetter = (input: InputValue | InputGetter): input is InputGetter =>
  Predicate.isFunction(input);

const liveOf = ([given]: readonly unknown[]) =>
  // SAFETY: every route's uploader options object has the LiveOptions fields with these types, and the binding reads nothing else from it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the route's option type lives in its generic parameters, so no runtime check can name it
  given as LiveOptions | undefined;

const lazyUploader = <
  Result,
  Meta,
  Proof extends UploadProof,
  Options extends readonly unknown[],
>(
  route: RouteHandle<Result, Meta, Proof, Options>,
  latest: { readonly current: LiveOptions | undefined }
): Omit<Uploader<Result, Meta, Proof>, "destroy"> => {
  const config = latest.current?.config ?? route.config ?? null;

  const blank: UploaderSnapshot<Result, Meta, Proof> = {
    accept:
      latest.current?.sourceAccept ??
      config?.accept.map(({ pattern }) => pattern) ??
      [],
    config,
    error: null,
    files: [],
    progress: { bytesPerSecond: 0, eta: null, loaded: 0, percent: 0, total: 0 },
    refs: [],
    rejections: [],
    status: "idle",
  };

  let uploader: Uploader<Result, Meta, Proof> | null = null;
  let destroyed = false;
  let unmounted = false;
  let subscribers = 0;

  const read = () => latest.current ?? {};

  const build = () => {
    const options: LiveOptions = {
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

    const args: readonly unknown[] = [options];

    destroyed = false;
    // SAFETY: options is the caller's own uploader options with input swapped for a getter and the hooks for forwarders of the same signature, which every route's uploader accepts.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the route's option type lives in its generic parameters, so no runtime value can carry it
    uploader = route.uploader(...(args as Options));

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
    getSnapshot: () => uploader?.getSnapshot() ?? blank,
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
    // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and upload only hands the uploader's Promise to the caller
    upload: () => live().upload(),
  };
};

export const useUploader = <
  Result,
  Meta,
  Proof extends UploadProof,
  Options extends readonly unknown[],
>(
  route: RouteHandle<Result, Meta, Proof, Options>,
  ...options: Options
): BoundUploader<Result, Meta, Proof> => {
  const latest = useRef(liveOf(options));
  const [uploader] = useState(() => lazyUploader(route, latest));

  useInsertionEffect(() => {
    latest.current = liveOf(options);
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
    readonly onClick?: PickHandlers["click"];
    readonly onKeyDown?: PickHandlers["keydown"];
    readonly onKeyUp?: PickHandlers["keyup"];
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
  const pasting = options.paste === true;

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

  useEffect(() => {
    if (pasting) {
      document.addEventListener("paste", zone.paste);
    }

    return () => {
      document.removeEventListener("paste", zone.paste);
    };
  }, [pasting, zone]);

  const dropProps = {
    ...root,
    onDragEnter: zone.root.dragenter,
    onDragLeave: zone.root.dragleave,
    onDragOver: zone.root.dragover,
    onDrop: zone.root.drop,
  };

  return {
    inputProps: { ...input, onChange: zone.input.change },
    isDragging: state === "dragging",
    open: zone.open,
    rootProps:
      options.noClick === true
        ? dropProps
        : {
            ...dropProps,
            onClick: zone.pick.click,
            onKeyDown: zone.pick.keydown,
            onKeyUp: zone.pick.keyup,
          },
  };
};
