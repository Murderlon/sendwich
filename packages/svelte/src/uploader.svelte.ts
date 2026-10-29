import type { BoundUploader, Uploader, UploadProof } from "puppy/client";

export const createUploader = <
  Options extends readonly unknown[],
  Result,
  Meta,
  Proof extends UploadProof,
>(
  route: {
    readonly uploader: (...options: Options) => Uploader<Result, Meta, Proof>;
  },
  ...options: NoInfer<Options>
): BoundUploader<Result, Meta, Proof> => {
  const store = route.uploader(...options);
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
    get config() {
      return snapshot.config;
    },
    dismissRejection: store.dismissRejection,
    get error() {
      return snapshot.error;
    },
    get files() {
      return snapshot.files;
    },
    getSnapshot: store.getSnapshot,
    get progress() {
      return snapshot.progress;
    },
    get refs() {
      return snapshot.refs;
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
