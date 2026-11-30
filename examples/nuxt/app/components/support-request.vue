<script setup lang="ts">
import { useDropzone, useUploader } from "sendwich/vue";

import { attachments } from "~/lib/upload";

import type { RequestReply, SentRequest } from "../../server/support";

const uploader = useUploader(attachments, { preview: true });

const dz = useDropzone(uploader, { noClick: true, paste: true });

const sending = ref(false);

const problem = ref<string | null>(null);

const sent = ref<SentRequest | null>(null);

const sizeOf = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  return bytes < 1_000_000
    ? `${(bytes / 1000).toFixed(1)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
};

const extensionOf = (name: string) =>
  name.includes(".") ? (name.split(".").at(-1)?.toUpperCase() ?? "") : "FILE";

const send = async (event: SubmitEvent) => {
  if (!(event.currentTarget instanceof HTMLFormElement)) {
    return;
  }

  const form = event.currentTarget;

  problem.value = null;
  sending.value = true;

  try {
    const { canceled, completed, failed } = await uploader.upload();

    if (failed.length > 0 || canceled.length > 0) {
      problem.value = "Some attachments did not upload. Retry or remove them.";

      return;
    }

    const body = new FormData(form);

    for (const file of completed) {
      body.append("attachment", file.result.id);
    }

    const reply = await $fetch<RequestReply>("/api/requests", {
      body,
      ignoreResponseError: true,
      method: "POST",
    });

    if ("message" in reply) {
      problem.value = reply.message;

      return;
    }

    form.reset();

    for (const file of completed) {
      uploader.remove(file.id);
    }

    uploader.dismissRejection();

    sent.value = reply.sent;
  } finally {
    sending.value = false;
  }
};
</script>

<template>
  <section class="card space-y-5">
    <h2 class="font-semibold">New support request</h2>

    <div
      v-if="sent !== null"
      id="request-sent"
      role="status"
      class="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800"
    >
      <p class="font-semibold">
        Request #{{ sent.number }} sent with {{ sent.attachments.length }}
        {{ sent.attachments.length === 1 ? "attachment" : "attachments" }}
      </p>
      <ul class="mt-2 space-y-1">
        <li v-for="{ caption, id, name } in sent.attachments" :key="id">
          {{ name }}
          <span v-if="caption !== ''" class="text-green-700">
            · {{ caption }}</span
          >
        </li>
      </ul>
    </div>

    <form class="space-y-5" @submit.prevent="send">
      <label class="label">
        Subject
        <input name="subject" required class="field" />
      </label>

      <label class="label">
        Message
        <textarea name="message" rows="4" class="field" />
      </label>

      <div>
        <p class="label">Attachments</p>
        <div
          id="attachments-drop"
          v-bind="dz.rootProps"
          class="mt-1 rounded-lg border-2 border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-600 data-[state=dragging]:border-blue-500 data-[state=dragging]:bg-blue-50"
        >
          <input v-bind="dz.inputProps" />
          Drop files here, paste, or
          <button type="button" class="text-button" @click="dz.open">
            browse
          </button>
          <p class="mt-1 text-xs text-gray-500">
            PDF or images, up to 10 files of 25 MB each
          </p>
        </div>
        <p
          v-for="rejection in uploader.rejections"
          :key="rejection.id"
          role="alert"
          class="mt-2 text-sm text-red-600"
        >
          {{ rejection.message }}
        </p>
      </div>

      <ul id="attachments-files" class="space-y-3">
        <li
          v-for="file in uploader.files"
          :key="file.id"
          :data-state="file.status"
          class="flex gap-3 rounded-lg border border-gray-200 p-3 data-[state=failed]:border-red-300 data-[state=failed]:bg-red-50"
        >
          <span
            v-if="file.preview === null"
            class="flex size-12 shrink-0 items-center justify-center rounded-md bg-gray-100 text-xs font-semibold text-gray-500"
          >
            {{ extensionOf(file.name) }}
          </span>
          <img
            v-else
            :src="file.preview"
            alt=""
            class="size-12 shrink-0 rounded-md object-cover"
          />

          <div class="min-w-0 flex-1 space-y-2">
            <p class="flex justify-between gap-3 text-sm">
              <span class="truncate font-medium">{{ file.name }}</span>
              <span class="shrink-0 text-gray-500">{{
                sizeOf(file.size)
              }}</span>
            </p>

            <label class="block text-xs text-gray-600">
              Caption (optional)
              <input
                :value="file.meta.caption ?? ''"
                placeholder="What does this file show?"
                :disabled="
                  file.status !== 'idle' &&
                  file.status !== 'failed' &&
                  file.status !== 'canceled'
                "
                class="field"
                @input="
                  uploader.setMeta(file.id, {
                    caption: ($event.target as HTMLInputElement).value,
                  })
                "
              />
            </label>

            <div
              v-if="file.status === 'uploading'"
              role="progressbar"
              :aria-label="`Uploading ${file.name}`"
              :aria-valuenow="file.progress.percent"
              class="h-1.5 overflow-hidden rounded-full bg-gray-100"
            >
              <div
                class="h-full bg-blue-600 transition-[width]"
                :style="{ width: `${file.progress.percent}%` }"
              />
            </div>

            <p
              v-if="file.status === 'failed'"
              role="alert"
              class="text-sm text-red-600"
            >
              {{ file.error.message }}
            </p>

            <p class="flex gap-4">
              <button
                v-if="file.status === 'failed' || file.status === 'canceled'"
                type="button"
                class="text-button"
                @click="uploader.retry(file.id)"
              >
                Retry
              </button>
              <button
                v-if="file.status === 'queued' || file.status === 'uploading'"
                type="button"
                class="text-button"
                @click="uploader.cancel(file.id)"
              >
                Cancel
              </button>
              <button
                type="button"
                class="text-button"
                @click="uploader.remove(file.id)"
              >
                Remove
              </button>
            </p>
          </div>
        </li>
      </ul>

      <p
        v-if="problem !== null"
        id="request-problem"
        role="alert"
        class="text-sm text-red-600"
      >
        {{ problem }}
      </p>

      <button type="submit" :disabled="sending" class="button">
        {{ sending ? "Sending…" : "Send request" }}
      </button>
    </form>
  </section>
</template>
