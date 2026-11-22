<script lang="ts">
  import { createUploader, dropzone, fileInput } from "@puppy/svelte"
  import { resizeImage } from "puppy/image"
  import { avatar } from "#lib/upload.js"
  import type { SavedAvatar } from "#lib/upload.js"

  let { saved = null }: { saved?: SavedAvatar | null } = $props()

  const uploader = createUploader(avatar, {
    autoUpload: true,
    files: saved === null ? [] : [saved],
    preview: true,
    transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
  })

  const file = $derived(uploader.files[0])
</script>

<div {@attach dropzone(uploader, { paste: true })} class="drop" id="avatar-drop">
  <input {@attach fileInput(uploader)} />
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
{#if uploader.error}<p role="alert">{uploader.error.message}</p>{/if}
{#each uploader.rejections as r (r.id)}<p role="alert">{r.message}</p>{/each}

<style>
  .drop { border: 2px dashed #888; padding: 1rem; margin: 0.5rem 0; }
  img { max-width: 8rem; }
</style>
