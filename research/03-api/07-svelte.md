# Svelte 5 (`@puppy/svelte`)

```svelte
<script lang="ts">
  import { createUploader, dropzone, fileInput } from "@puppy/svelte"
  import { resizeImage } from "puppy/image"
  import { upload } from "$lib/upload"

  let { ticketId, config }: { ticketId: string; config?: RouteConfig<UploadRouter>["attachments"] } = $props()

  const uploader = createUploader(upload.attachments, {
    config,                                            // from +page.server.ts: routeConfig(uploadRouter).attachments
    input: () => ({ ticketId }),                       // getter, reads the current prop
    preview: true,
    transform: resizeImage({ maxWidth: 2048 }),
  })
</script>

<div {@attach dropzone(uploader, { paste: true })} class="drop">   <!-- role, tabindex, keyboard, data-state -->
  <input {@attach fileInput(uploader)} />                          <!-- explicit, nothing injected -->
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
```

Shape:

```ts
createUploader(route, options) → object with $state-backed getters (files, rejections, error, status, progress, refs) + methods
dropzone(uploader, opts) → Attachment     // drag/drop, paste, keyboard, data-state on the element
fileInput(uploader) → Attachment          // accept/multiple/required, visually hidden but focusable
```

**Pros**
- `{@attach …}` is the Svelte 5 idiom for "behavior on an element". There are no prop-getter spreads, and cleanup is automatic.
- An explicit `fileInput` attachment means puppy never injects DOM. That matches React's and Vue's `inputProps`.
- `$state`-backed getters make `uploader.files` reactive in markup, with no stores and no `$` prefix.
- Called in component init, the uploader is tied to the component lifecycle. It's created once and destroyed on unmount.

**Cons**
- Attachments need Svelte 5.29 or later. Older Svelte 5 apps would need a `use:` action fallback, which means two APIs to document.
- A getter-object can't be destructured without losing reactivity (the same footgun as Vue).

**Alternatives**
- `use:dropzone={uploader}` action. Works on every Svelte version, but feels legacy in Svelte 5.
- Prop-getter spread `{...dz.rootProps}`, mirroring React exactly. More consistent across frameworks, less idiomatic.
- A Svelte store (`$uploader.files`). Svelte 4 compatible, but runes are the present and future.
