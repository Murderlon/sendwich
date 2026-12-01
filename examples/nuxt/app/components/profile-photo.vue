<script setup lang="ts">
import { resizeImage } from "sendwich/image";
import { useDropzone, useUploader } from "sendwich/vue";

import { avatar } from "~/lib/upload";
import type { SavedAvatar } from "~/lib/upload";

const { data } = await useFetch<{ readonly saved: SavedAvatar | null }>(
  "/api/avatar"
);

const saved = data.value?.saved ?? null;

const uploader = useUploader(avatar, {
  autoUpload: true,
  files: saved === null ? [] : [saved],
  preview: true,
  source: { maxSize: "20MB" },
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

const dz = useDropzone(uploader, { paste: true });

const file = computed(() => uploader.files[0]);

const complete = computed(() => file.value?.status === "complete");

const photo = computed(() =>
  file.value?.status === "complete"
    ? file.value.result.url
    : (file.value?.preview ?? null)
);

const status = computed(() => {
  if (file.value === undefined || file.value.status === "canceled") {
    return "Click or drop a PNG, JPG or WebP image";
  }

  if (file.value.status === "complete") {
    return "Saved";
  }

  return file.value.status === "uploading"
    ? `Uploading… ${file.value.progress.percent}%`
    : "Uploading…";
});
</script>

<template>
  <section class="card flex items-center gap-5">
    <div
      id="avatar-drop"
      v-bind="dz.rootProps"
      aria-label="Change profile photo"
      class="size-20 shrink-0 cursor-pointer overflow-hidden rounded-full bg-gray-100 ring-1 ring-gray-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 data-[state=dragging]:ring-4 data-[state=dragging]:ring-blue-300"
    >
      <input v-bind="dz.inputProps" />
      <svg
        v-if="photo === null"
        viewBox="0 0 24 24"
        aria-hidden="true"
        class="size-full p-4"
      >
        <path
          class="fill-gray-400"
          d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5Z"
        />
      </svg>
      <img
        v-else
        :id="complete ? 'saved-avatar' : undefined"
        :src="photo"
        :alt="complete ? 'Your profile photo' : ''"
        :class="['size-full object-cover', { 'opacity-60': !complete }]"
      />
    </div>

    <div class="min-w-0 space-y-1">
      <h2 class="font-semibold">Profile photo</h2>
      <p v-if="file?.status === 'failed'" class="flex gap-3 text-sm">
        <span role="alert" class="text-red-600">{{ file.error.message }}</span>
        <button
          type="button"
          class="text-button"
          @click="uploader.retry(file.id)"
        >
          Retry
        </button>
      </p>
      <p v-else class="text-sm text-gray-500">{{ status }}</p>
      <p
        v-for="rejection in uploader.rejections"
        :key="rejection.id"
        role="alert"
        class="text-sm text-red-600"
      >
        {{ rejection.message }}
      </p>
    </div>
  </section>
</template>
