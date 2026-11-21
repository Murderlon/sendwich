import type { BoundUploader, Uploader } from "puppy/client";

export const createUploader = <
  Options extends readonly unknown[],
  Result,
  Meta,
>(
  handle: {
    readonly uploader: (...options: Options) => Uploader<Result, Meta>;
  },
  ...options: NoInfer<Options>
): BoundUploader<Result, Meta> => {
  const store = handle.uploader(...options);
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
    get error() {
      return snapshot.error;
    },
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
    get progress() {
      return snapshot.progress;
    },
    get rejections() {
      return snapshot.rejections;
    },
    remove: store.remove,
    reset: store.reset,
    retry: store.retry,
    setMeta: store.setMeta,
    get status() {
      return snapshot.status;
    },
    subscribe: store.subscribe,
    upload: store.upload,
  };
};
