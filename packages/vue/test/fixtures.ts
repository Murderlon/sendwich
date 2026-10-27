import { useDropzone, useUploader } from "@puppy/vue";
import * as Effect from "effect/Effect";
import { createClient } from "puppy/client";
import type { RouteContract } from "puppy/server";
import { defineComponent } from "vue";
import type { PropType } from "vue";

interface AttachmentsRoute extends RouteContract {
  readonly inputIn: { readonly ticketId: string };
  readonly metaIn: { readonly caption?: string };
  readonly result: { readonly ticketId: string };
}

export interface TestRouter {
  readonly $types?: {
    readonly routes: { readonly attachments: AttachmentsRoute };
    readonly errorData: unknown;
  };
}

export const upload = createClient<TestRouter>();

export const config = {
  accept: [
    { maxSize: 1_000_000, pattern: "application/pdf" },
    { maxSize: 1_000_000, pattern: "image/png" },
  ],
  inputRequired: true,
  maxFiles: 10,
};

export const Attachments = defineComponent({
  props: {
    attempts: { default: 3, type: Number },
    config: {
      default: undefined,
      // SAFETY: Vue checks at runtime that the prop is an object, and PropType only names which object the test passes.
      type: Object as PropType<typeof config | undefined>,
    },
    ticketId: { required: true, type: String },
  },
  setup: (props) => {
    const uploader = useUploader(upload.attachments, {
      config: props.config,
      input: () => ({ ticketId: props.ticketId }),
      retry: { attempts: props.attempts },
    });

    const { rootProps, inputProps, open } = useDropzone(uploader, {
      noClick: true,
      paste: true,
    });

    return { inputProps, open, rootProps, uploader };
  },
  template: `
    <div v-bind="rootProps">
      <input v-bind="inputProps" />
      Drop files or <button type="button" @click="open">browse</button>
    </div>

    <ul>
      <li v-for="f in uploader.files" :key="f.id" :data-state="f.status">
        <img v-if="f.preview" :src="f.preview" alt="" />
        {{ f.name }}
        <input
          :value="f.meta.caption ?? ''"
          @input="uploader.setMeta(f.id, { caption: $event.target.value })"
        />
        <progress v-if="f.status === 'uploading'" :value="f.progress.percent" max="100" />
        <button v-if="f.status === 'failed'" @click="uploader.retry(f.id)">Retry</button>
        <button @click="uploader.remove(f.id)">Remove</button>
      </li>
    </ul>

    <p v-for="r in uploader.rejections" :key="r.id" role="alert">{{ r.message }}</p>
    <input v-for="ref in uploader.refs" :key="ref" type="hidden" name="attachments" :value="ref" />
    <button :disabled="uploader.status === 'busy'" @click="uploader.upload()">Upload</button>
  `,
});

const pngBytes = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
  ),
  (char) => char.codePointAt(0) ?? 0
);

export const png = (name: string) =>
  new File([pngBytes], name, { type: "image/png" });

export const text = (name: string) =>
  new File(["hello"], name, { type: "text/plain" });

export const until = (check: () => boolean) =>
  Effect.repeat(Effect.sleep("20 millis"), { until: check }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orDie
  );
