import { useDropzone, useUploader } from "@puppy/vue";
import * as Effect from "effect/Effect";
import { httpUpload } from "puppy/client";
import type { CompletedFile } from "puppy/client";
import { defineComponent } from "vue";
import type { PropType } from "vue";

export const attachments = httpUpload<
  unknown,
  { readonly caption?: string },
  { readonly ticketId: string }
>({
  accept: ["application/pdf", "image/png"],
  fields: ({ input, meta }) => ({
    caption: meta.caption ?? "",
    ticketId: input.ticketId,
  }),
  maxFiles: 10,
  maxSize: "1MB",
  url: "/api/upload",
});

export const Attachments = defineComponent({
  props: {
    attempts: { default: 3, type: Number },
    saved: {
      default: () => [],
      // SAFETY: Vue checks the prop against Array at runtime, and PropType only names the element type for TypeScript.
      type: Array as PropType<
        readonly CompletedFile<unknown, { readonly caption?: string }>[]
      >,
    },
    ticketId: { required: true, type: String },
  },
  setup: (props) => {
    const uploader = useUploader(attachments, {
      files: props.saved,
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
    <button :disabled="uploader.status === 'uploading'" @click="uploader.upload()">Upload</button>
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
