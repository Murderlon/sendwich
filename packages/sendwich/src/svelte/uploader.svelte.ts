import type { BoundUploader, Uploader } from "sendwich/client";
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
  const { destroy, ...actions } = store;
  let snapshot = $state.raw(store.getSnapshot());

  $effect(() => {
    const stop = store.subscribe((next) => {
      snapshot = next;
    });

    snapshot = store.getSnapshot();

    return () => {
      stop();
      destroy();
    };
  });

  return {
    ...actions,
    get accept() {
      return snapshot.accept;
    },
    get failed() {
      return snapshot.failed;
    },
    get files() {
      return snapshot.files;
    },
    get maxFiles() {
      return snapshot.maxFiles;
    },
    get progress() {
      return snapshot.progress;
    },
    get rejections() {
      return snapshot.rejections;
    },
    get resumable() {
      return snapshot.resumable;
    },
    get status() {
      return snapshot.status;
    },
  };
};
