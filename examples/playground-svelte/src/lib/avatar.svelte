<script lang="ts">
  import { createUploader, dropzone, fileInput } from "@puppy/svelte"
  import { resizeImage } from "puppy/image"
  import type { SavedAvatar } from "#lib/upload.js"
  import { avatar, saveAvatar } from "#lib/upload.js"

  const uploader = createUploader(avatar, {
    autoUpload: true,
    preview: true,
    transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
  })

  const file = $derived(uploader.files[0])

  const sent = new Set<string>()

  let saved = $state<{ readonly id: string; readonly answer: SavedAvatar } | null>(null)

  $effect(() => {
    if (file?.status !== "complete" || sent.has(file.id)) {
      return
    }

    sent.add(file.id)

    const { id, result } = file

    const save = async () => {
      saved = { answer: await saveAvatar(result.token), id }
    }

    void save()
  })

  const answer = $derived(saved !== null && saved.id === file?.id ? saved.answer : null)
</script>

<div {@attach dropzone(uploader, { paste: true })} class="drop" id="avatar-drop">
  <input {@attach fileInput(uploader)} />
  {#if file?.preview}<img src={file.preview} alt="" />{:else}Drop a photo or press Enter{/if}
</div>
{#if file?.status === "uploading"}<progress value={file.progress.percent} max="100"></progress>{/if}
{#if answer?.url}
  <p id="saved-avatar">Saved as {answer.key} <img src={answer.url} alt="Your avatar" /></p>
{/if}
{#if answer?.message}<p role="alert">{answer.message}</p>{/if}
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
