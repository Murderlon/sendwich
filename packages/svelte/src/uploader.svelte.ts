import type { Uploader, UploaderSnapshot } from "puppy/client";

export type SvelteUploader<Result, Meta, Data> = UploaderSnapshot<
  Result,
  Meta,
  Data
> &
  Omit<Uploader<Result, Meta, Data>, "destroy">;

export const createUploader = <
  Options extends readonly unknown[],
  Result,
  Meta,
  Data,
>(
  route: {
    readonly uploader: (...options: Options) => Uploader<Result, Meta, Data>;
  },
  ...options: NoInfer<Options>
): SvelteUploader<Result, Meta, Data> => {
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
    add: store.add,
    cancel: store.cancel,
    clearRejections: store.clearRejections,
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
    sourceAccept: store.sourceAccept,
    get status() {
      return snapshot.status;
    },
    subscribe: store.subscribe,
    upload: store.upload,
  };
};
