<script lang="ts">
  import { createUploader, dropzone, fileInput } from "@puppy/svelte"
  import type { FixtureProps } from "./router.js"
  import { upload } from "./upload.js"
  import type { AttachmentsUploader } from "./upload.js"

  let { ticketId, config, disabled = false, expose }: FixtureProps & {
    expose?: (uploader: AttachmentsUploader) => void
  } = $props()

  const uploader = createUploader(upload.attachments, {
    config,
    input: () => ({ ticketId }),
  })

  expose?.(uploader)
</script>

<div {@attach dropzone(uploader, { disabled, paste: true })} class="drop">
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
      <button onclick={() => uploader.remove(f.id)}>Remove</button>
    </li>
  {/each}
</ul>

{#each uploader.rejections as r (r.id)}<p role="alert">{r.message}</p>{/each}
{#each uploader.refs as ref (ref)}<input type="hidden" name="attachments" value={ref} />{/each}
<button disabled={uploader.status === "busy"} onclick={() => uploader.upload()}>Upload</button>
