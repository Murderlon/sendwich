<script lang="ts">
  import { useDropzone, useUploader } from "sendwich/svelte"
  import { resizeImage } from "sendwich/image"
  import { avatar } from "#lib/upload.js"
  import type { SavedAvatar } from "#lib/upload.js"

  let { saved = null }: { saved?: SavedAvatar | null } = $props()

  const transform = resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 })

  const uploader = useUploader(avatar, () => ({
    autoUpload: true,
    files: saved === null ? [] : [saved],
    preview: true,
    transform,
  }))

  const file = $derived(uploader.files[0])

  const dz = useDropzone(uploader, () => ({ paste: true }))
</script>

<div {...dz.rootProps} class="drop" id="avatar-drop">
  <input {...dz.inputProps} />
  {#if file?.preview}<img src={file.preview} alt="" />{:else}Drop a photo or press Enter{/if}
</div>
{#if file?.status === "uploading"}<progress value={file.progress.percent} max="100"></progress>{/if}
{#if file?.status === "complete"}
  <p id="saved-avatar">Saved as {file.result.key} <img src={file.result.url} alt="Your avatar" /></p>
{/if}
{#if file?.status === "failed"}
  <p role="alert">{file.error.message}</p>
  <button onclick={() => uploader.retry(file.id)}>Retry</button>
{/if}
{#each uploader.rejections as r (r.id)}<p role="alert">{r.message}</p>{/each}

<style>
  .drop { border: 2px dashed #888; padding: 1rem; margin: 0.5rem 0; }
  img { max-width: 8rem; }
</style>
