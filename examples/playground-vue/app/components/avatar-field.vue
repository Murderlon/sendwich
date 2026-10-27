<script setup lang="ts">
import { useDropzone, useUploader } from "@puppy/vue";
import type { RouteConfig } from "puppy/server";

import { upload } from "~/lib/upload";

import type { UploadRouter } from "../../server/upload";

const props = defineProps<{ config?: RouteConfig<UploadRouter>["avatar"] }>();

const avatar = useUploader(upload.avatar, {
  autoUpload: true,
  config: props.config,
});

const { rootProps, inputProps } = useDropzone(avatar, { required: true });
</script>

<template>
  <div id="avatar-drop" v-bind="rootProps" class="drop">
    <input v-bind="inputProps" />
    <img
      v-if="avatar.files[0]?.preview"
      :src="avatar.files[0].preview"
      alt=""
    />
    Drop a PNG, click, or press Enter
  </div>
  <ul id="avatar-files">
    <li v-for="f in avatar.files" :key="f.id" :data-state="f.status">
      <strong>{{ f.name }}</strong> <span>{{ f.status }}</span>
      <button
        v-if="f.status === 'failed'"
        type="button"
        @click="avatar.retry(f.id)"
      >
        Retry
      </button>
    </li>
  </ul>
  <p v-for="r in avatar.rejections" :key="r.id" role="alert">
    {{ r.message }}
  </p>
</template>
