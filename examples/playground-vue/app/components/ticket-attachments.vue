<script setup lang="ts">
import { useDropzone, useUploader } from "@puppy/vue";
import type { RouterConfig } from "puppy/server";

import { upload } from "~/lib/upload";

import type { UploadRouter } from "../../server/upload";

const props = defineProps<{
  ticketId: string;
  config?: RouterConfig<UploadRouter>["attachments"];
}>();

const uploader = useUploader(upload.attachments, {
  config: props.config,
  input: () => ({ ticketId: props.ticketId }),
});

const { rootProps, inputProps, open, isDragging } = useDropzone(uploader, {
  noClick: true,
  paste: true,
});
</script>

<template>
  <div id="attachments-drop" v-bind="rootProps" class="drop">
    <input v-bind="inputProps" />
    {{ isDragging ? "Release to add" : "Drop files, paste an image, or" }}
    <button type="button" @click="open">browse</button>
  </div>

  <ul id="attachments-files">
    <li v-for="f in uploader.files" :key="f.id" :data-state="f.status">
      <img v-if="f.preview" :src="f.preview" alt="" />
      <strong>{{ f.name }}</strong>
      <input
        :value="f.meta.caption ?? ''"
        aria-label="Caption"
        @input="
          uploader.setMeta(f.id, {
            caption: ($event.target as HTMLInputElement).value,
          })
        "
      />
      <span class="status">{{ f.status }}</span>
      <progress
        v-if="f.status === 'uploading'"
        :value="f.progress.percent"
        max="100"
      />
      <span v-if="f.status === 'failed'" role="alert">{{
        f.error.message
      }}</span>
      <button
        v-if="f.status === 'uploading' || f.status === 'queued'"
        type="button"
        @click="uploader.cancel(f.id)"
      >
        Cancel
      </button>
      <button
        v-if="f.status === 'failed'"
        type="button"
        @click="uploader.retry(f.id)"
      >
        Retry
      </button>
      <button type="button" @click="uploader.remove(f.id)">Remove</button>
    </li>
  </ul>

  <p v-for="r in uploader.rejections" :key="r.id" role="alert">
    {{ r.message }}
  </p>
  <input
    v-for="ref in uploader.refs"
    :key="ref"
    type="hidden"
    name="attachments"
    :value="ref"
  />
  <button
    type="button"
    :disabled="uploader.status === 'busy'"
    @click="uploader.upload()"
  >
    Upload
  </button>
</template>
