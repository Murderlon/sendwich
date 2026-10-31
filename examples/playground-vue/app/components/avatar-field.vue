<script setup lang="ts">
import { useDropzone, useUploader } from "@puppy/vue";
import { resizeImage } from "puppy/image";

import type { SavedAvatar } from "~/lib/upload";
import { avatar as handle, saveAvatar } from "~/lib/upload";

const avatar = useUploader(handle, {
  autoUpload: true,
  preview: true,
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

const { rootProps, inputProps } = useDropzone(avatar, { required: true });

const sent = new Set<string>();

const saved = ref<{ readonly id: string; readonly answer: SavedAvatar } | null>(
  null
);

watchEffect(() => {
  const [file] = avatar.files;

  if (file?.status !== "complete" || sent.has(file.id)) {
    return;
  }

  sent.add(file.id);

  const save = async () => {
    saved.value = { answer: await saveAvatar(file.result.token), id: file.id };
  };

  void save();
});

const answer = computed(() =>
  saved.value !== null && saved.value.id === avatar.files[0]?.id
    ? saved.value.answer
    : null
);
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
  <p v-if="answer?.url" id="saved-avatar">
    Saved as {{ answer.key }} <img :src="answer.url" alt="Your avatar" />
  </p>
  <p v-if="answer?.message" role="alert">{{ answer.message }}</p>
  <p v-if="avatar.files[0]?.status === 'failed'" role="alert">
    {{ avatar.files[0].error.message }}
  </p>
  <p v-if="avatar.error" role="alert">{{ avatar.error.message }}</p>
  <p v-for="r in avatar.rejections" :key="r.id" role="alert">
    {{ r.message }}
  </p>
</template>
