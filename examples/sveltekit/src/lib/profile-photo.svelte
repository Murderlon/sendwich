<script lang="ts">
  import { resizeImage } from "sendwich/image"
  import { useDropzone, useUploader } from "sendwich/svelte"

  import { avatar } from "#lib/upload.js"
  import type { SavedAvatar } from "#lib/upload.js"

  let { saved }: { saved: SavedAvatar | null } = $props()

  const transform = resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 })

  const uploader = useUploader(avatar, () => ({
    autoUpload: true,
    files: saved === null ? [] : [saved],
    preview: true,
    source: { maxSize: "20MB" },
    transform,
  }))

  const dz = useDropzone(uploader, () => ({ paste: true }))

  const file = $derived(uploader.files[0])

  const complete = $derived(file?.status === "complete")

  const photo = $derived(
    file?.status === "complete" ? file.result.url : (file?.preview ?? null)
  )

  const status = $derived.by(() => {
    if (file === undefined || file.status === "canceled") {
      return "Click or drop a PNG, JPG or WebP image"
    }

    if (file.status === "complete") {
      return "Saved"
    }

    return file.status === "uploading"
      ? `Uploading… ${file.progress.percent}%`
      : "Uploading…"
  })
</script>

<section class="card flex items-center gap-5">
  <div
    {...dz.rootProps}
    id="avatar-drop"
    aria-label="Change profile photo"
    class="size-20 shrink-0 cursor-pointer overflow-hidden rounded-full bg-gray-100 ring-1 ring-gray-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 data-[state=dragging]:ring-4 data-[state=dragging]:ring-blue-300"
  >
    <input {...dz.inputProps} />
    {#if photo === null}
      <svg viewBox="0 0 24 24" aria-hidden="true" class="size-full p-4">
        <path
          class="fill-gray-400"
          d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5Z"
        />
      </svg>
    {:else}
      <img
        id={complete ? "saved-avatar" : undefined}
        src={photo}
        alt={complete ? "Your profile photo" : ""}
        class={["size-full object-cover", { "opacity-60": !complete }]}
      />
    {/if}
  </div>

  <div class="min-w-0 space-y-1">
    <h2 class="font-semibold">Profile photo</h2>
    {#if file?.status === "failed"}
      <p class="flex gap-3 text-sm">
        <span role="alert" class="text-red-600">{file.error.message}</span>
        <button type="button" class="text-button" onclick={() => uploader.retry(file.id)}>
          Retry
        </button>
      </p>
    {:else}
      <p class="text-sm text-gray-500">{status}</p>
    {/if}
    {#each uploader.rejections as rejection (rejection.id)}
      <p role="alert" class="text-sm text-red-600">{rejection.message}</p>
    {/each}
  </div>
</section>
