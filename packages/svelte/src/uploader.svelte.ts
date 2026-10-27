import type { Uploader, UploaderSnapshot } from "puppy/client";

export type SvelteUploader<Result, Meta, Data> = Uploader<Result, Meta, Data> &
  Omit<UploaderSnapshot<Result, Meta, Data>, "config">;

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
    ...store,
    get error() {
      return snapshot.error;
    },
    get files() {
      return snapshot.files;
    },
    get progress() {
      return snapshot.progress;
    },
    get refs() {
      return snapshot.refs;
    },
    get rejections() {
      return snapshot.rejections;
    },
    get status() {
      return snapshot.status;
    },
  };
};
