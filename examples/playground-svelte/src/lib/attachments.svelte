<script lang="ts">
  import { createUploader, dropzone, fileInput } from "@puppy/svelte"
  import { resizeImage } from "puppy/image"
  import type { RouterConfig } from "puppy/server"
  import { upload } from "#lib/upload.js"
  import type { UploadRouter } from "#lib/server/uploads.js"

  let { ticketId, config }: { ticketId: string; config?: RouterConfig<UploadRouter>["attachments"] } = $props()

  const uploader = createUploader(upload.attachments, {
    config,
    input: () => ({ ticketId }),
    preview: true,
    transform: resizeImage({ maxWidth: 2048 }),
  })
</script>

<div {@attach dropzone(uploader, { paste: true })} class="drop">
  <input {@attach fileInput(uploader)} />
  Drop files or press Enter to browse
</div>

<ul>
  {#each uploader.files as f (f.id)}
    <li data-state={f.status}>
      {#if f.preview}<img src={f.preview} alt="" />{/if}
      {f.name}
      <input value={f.meta.caption ?? ""} oninput={(e) => uploader.setMeta(f.id, { caption: e.currentTarget.value })} />
      {#if f.status === "uploading"}<progress value={f.progress.percent} max="100"></progress>{/if}
      {#if f.status === "failed"}<button onclick={() => uploader.retry(f.id)}>Retry</button>{/if}
      {#if f.status === "uploading" || f.status === "queued"}<button onclick={() => uploader.cancel(f.id)}>Cancel</button>{/if}
      <button onclick={() => uploader.remove(f.id)}>Remove</button>
      <span class="status">{f.status}{#if f.status === "failed"}: {f.error.code}{#if "hint" in f.error && f.error.hint}{` (${f.error.hint})`}{/if}, {f.error.message}{/if}</span>
    </li>
  {/each}
</ul>

{#each uploader.rejections as r (r.id)}<p role="alert">{r.message}</p>{/each}
{#if uploader.error}<p role="alert">{uploader.error.code}: {uploader.error.message}</p>{/if}
{#each uploader.refs as ref (ref)}<input type="hidden" name="attachments" value={ref} />{/each}
<button disabled={uploader.status === "busy"} onclick={() => uploader.upload()}>Upload</button>

<style>
  .drop { border: 2px dashed #888; padding: 1rem; margin: 0.5rem 0; }
  .drop:global([data-state="dragging"]) { background: #e8f0ff; border-color: #36c; }
  li img { height: 4rem; object-fit: cover; width: 4rem; }
</style>
