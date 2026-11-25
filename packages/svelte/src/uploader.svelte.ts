import type { BoundUploader, Uploader } from "puppy/client";
import { untrack } from "svelte";

type Callable = (...options: never) => void;

type PlainInput<Options> = {
  readonly [Key in keyof Options]: Key extends "input"
    ? Exclude<Options[Key], Callable>
    : Options[Key];
};

type Getters<Options extends readonly unknown[]> = {
  readonly [Index in keyof Options]: () => PlainInput<
    Exclude<Options[Index], Callable>
  >;
};

export const useUploader = <Options extends readonly unknown[], Result, Meta>(
  handle: {
    readonly uploader: (...options: Options) => Uploader<Result, Meta>;
  },
  ...options: NoInfer<Getters<Options>>
): BoundUploader<Result, Meta> => {
  const [given] = options;
  const args: readonly unknown[] = [() => untrack(() => given?.()) ?? {}];
  // SAFETY: args holds a getter for the caller's own uploader options, which every handle's uploader accepts in place of the options.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the handle's option type lives in its generic parameters, so no runtime value can carry it
  const store = handle.uploader(...(args as Options));
  let snapshot = $state.raw(store.getSnapshot());

  $effect(() => {
    const stop = store.subscribe((next) => {
      snapshot = next;
    });

    snapshot = store.getSnapshot();

    return () => {
      stop();
      store.destroy();
    };
  });

  return {
    get accept() {
      return snapshot.accept;
    },
    add: store.add,
    cancel: store.cancel,
    dismissRejection: store.dismissRejection,
    get failed() {
      return snapshot.failed;
    },
    get files() {
      return snapshot.files;
    },
    getSnapshot: store.getSnapshot,
    get maxFiles() {
      return snapshot.maxFiles;
    },
    pause: store.pause,
    get progress() {
      return snapshot.progress;
    },
    get rejections() {
      return snapshot.rejections;
    },
    remove: store.remove,
    reset: store.reset,
    get resumable() {
      return snapshot.resumable;
    },
    resume: store.resume,
    retry: store.retry,
    setMeta: store.setMeta,
    get status() {
      return snapshot.status;
    },
    subscribe: store.subscribe,
    upload: store.upload,
  };
};
