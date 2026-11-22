<script setup lang="ts">
import { useDropzone, useUploader } from "@puppy/vue";
import { resizeImage } from "puppy/image";

import { avatar as handle } from "~/lib/upload";
import type { SavedAvatar } from "~/lib/upload";

const { data: saved } = await useFetch<SavedAvatar | null>("/api/avatar");

const avatar = useUploader(handle, {
  autoUpload: true,
  files: saved.value ? [saved.value] : [],
  preview: true,
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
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
    <span v-else>Drop a photo, click, or press Enter</span>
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
  <p v-if="avatar.files[0]?.status === 'complete'" id="saved-avatar">
    Saved as {{ avatar.files[0].result.key }}
    <img :src="avatar.files[0].result.url" alt="Your avatar" />
  </p>
  <p v-if="avatar.files[0]?.status === 'failed'" role="alert">
    {{ avatar.files[0].error.message }}
  </p>
  <p v-if="avatar.error" role="alert">{{ avatar.error.message }}</p>
  <p v-for="r in avatar.rejections" :key="r.id" role="alert">
    {{ r.message }}
  </p>
</template>
