import * as Predicate from "effect/Predicate";
import type { Uploader, UploaderSnapshot } from "puppy/client";
import { createDropzone, paste } from "puppy/dom";
import type { Dropzone, DropzoneSnapshot, DropzoneUploader } from "puppy/dom";
import {
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

export type ReactUploader<Result, Meta, Data> = UploaderSnapshot<
  Result,
  Meta,
  Data
> &
  Omit<Uploader<Result, Meta, Data>, "destroy">;

interface RouteHandle<Result, Meta, Data, Options extends readonly unknown[]> {
  readonly uploader: (...options: Options) => Uploader<Result, Meta, Data>;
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
  readonly config?: UploaderSnapshot<unknown, unknown, unknown>["config"];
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

const blankSnapshot = <Result, Meta, Data>(
  config: LiveOptions["config"]
): UploaderSnapshot<Result, Meta, Data> => ({
  config: config ?? null,
  error: null,
  files: [],
  progress: { bytesPerSecond: 0, eta: null, loaded: 0, percent: 0, total: 0 },
  refs: [],
  rejections: [],
  status: "idle",
});

const lazyUploader = <Result, Meta, Data, Options extends readonly unknown[]>(
  route: RouteHandle<Result, Meta, Data, Options>,
  latest: { readonly current: LiveOptions | undefined }
): Omit<Uploader<Result, Meta, Data>, "destroy"> => {
  const blank = blankSnapshot<Result, Meta, Data>(latest.current?.config);
  let uploader: Uploader<Result, Meta, Data> | null = null;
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
    clearRejections: () => {
      live().clearRejections();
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
    sourceAccept: latest.current?.sourceAccept ?? null,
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
  Data,
  Options extends readonly unknown[],
>(
  route: RouteHandle<Result, Meta, Data, Options>,
  ...options: Options
): ReactUploader<Result, Meta, Data> => {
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

export interface DropzoneOptions {
  readonly paste?: boolean;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly noClick?: boolean;
}

const reactEvents = {
  change: "onChange",
  click: "onClick",
  dragenter: "onDragEnter",
  dragleave: "onDragLeave",
  dragover: "onDragOver",
  drop: "onDrop",
  keydown: "onKeyDown",
  keyup: "onKeyUp",
} as const;

type DomEvent = keyof typeof reactEvents;

const reactNames = new Map<string, string>(Object.entries(reactEvents));

type ReactHandlers<Handlers> = {
  readonly [
    Name in keyof Handlers & DomEvent as (typeof reactEvents)[Name]
  ]: Handlers[Name];
};

const reactHandlers = <
  Handlers extends Partial<Record<DomEvent, unknown>> &
    Record<Exclude<keyof Handlers, DomEvent>, never>,
>(
  handlers: Handlers
) =>
  // SAFETY: each entry keeps its handler and only renames the key through reactEvents, which is what ReactHandlers maps.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries cannot carry a key-renaming mapped type
  Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      reactNames.get(name) ?? name,
      handler,
    ])
  ) as ReactHandlers<Handlers>;

export interface ReactDropzone {
  readonly rootProps: DropzoneSnapshot["root"] &
    ReactHandlers<Dropzone["root"]>;
  readonly inputProps: DropzoneSnapshot["input"] &
    ReactHandlers<Dropzone["input"]>;
  readonly isDragging: boolean;
  readonly open: () => void;
}

export const useDropzone = (
  uploader: DropzoneUploader,
  options: DropzoneOptions = {}
): ReactDropzone => {
  const { add, getSnapshot, sourceAccept, subscribe } = uploader;
  const disabled = options.disabled === true;
  const noClick = options.noClick === true;
  const pasting = options.paste === true;
  const required = options.required === true;

  const [mounted, setMounted] = useState(() => new AbortController());
  const { signal } = mounted;

  useEffect(() => {
    if (mounted.signal.aborted) {
      setMounted(new AbortController());
    }

    return () => {
      mounted.abort();
    };
  }, [mounted]);

  const zone = useMemo(
    () =>
      createDropzone(
        { add, getSnapshot, sourceAccept, subscribe },
        { disabled, noClick, required, signal }
      ),
    [
      add,
      getSnapshot,
      sourceAccept,
      subscribe,
      disabled,
      noClick,
      required,
      signal,
    ]
  );

  const handlers = useMemo(
    () => ({
      input: reactHandlers(zone.input),
      root: reactHandlers(zone.root),
    }),
    [zone]
  );

  const { input, root, state } = useSyncExternalStore(
    zone.subscribe,
    zone.getSnapshot,
    zone.getSnapshot
  );

  useEffect(
    () => (pasting && !disabled ? paste(document, { add }) : undefined),
    [pasting, disabled, add]
  );

  return {
    inputProps: { ...input, ...handlers.input },
    isDragging: state === "dragging",
    open: zone.open,
    rootProps: { ...root, ...handlers.root },
  };
};
