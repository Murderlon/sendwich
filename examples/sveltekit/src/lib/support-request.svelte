<script lang="ts">
  import { enhance } from "$app/forms"
  import type { SubmitFunction } from "$app/forms"
  import { useDropzone, useUploader } from "sendwich/svelte"

  import type { SentRequest } from "#lib/server/support.js"
  import { attachments } from "#lib/upload.js"

  import type { ActionData } from "../routes/$types.js"

  let { form }: { form: ActionData } = $props()

  const uploader = useUploader(attachments, () => ({ preview: true }))

  const dz = useDropzone(uploader, () => ({ noClick: true, paste: true }))

  let sending = $state(false)

  let problem = $state<string | null>(null)

  const refusal = $derived(
    problem ?? (!sending && form !== null && "message" in form ? form.message : null)
  )

  const sizeOf = (bytes: number) => {
    if (bytes < 1000) {
      return `${bytes} B`
    }

    return bytes < 1_000_000
      ? `${(bytes / 1000).toFixed(1)} KB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`
  }

  const extensionOf = (name: string) =>
    name.includes(".") ? (name.split(".").at(-1)?.toUpperCase() ?? "") : "FILE"

  const send: SubmitFunction<{ sent: SentRequest }, { message: string }> = async ({ cancel, formData }) => {
    problem = null
    sending = true

    const { completed, failed } = await uploader.upload()

    if (failed.length > 0) {
      problem = "Some attachments did not upload. Retry or remove them."
      sending = false
      cancel()

      return
    }

    for (const file of completed) {
      formData.append("attachment", file.result.id)
    }

    return async ({ result, update }) => {
      if (result.type === "success") {
        for (const file of completed) {
          uploader.remove(file.id)
        }

        for (const file of uploader.files) {
          if (file.status === "canceled") {
            uploader.remove(file.id)
          }
        }

        uploader.dismissRejection()
      }

      await update()
      sending = false
    }
  }
</script>

<section class="card space-y-5">
  <h2 class="font-semibold">New support request</h2>

  {#if form?.sent}
    <div
      id="request-sent"
      role="status"
      class="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800"
    >
      <p class="font-semibold">
        Request #{form.sent.number} sent with {form.sent.attachments.length}
        {form.sent.attachments.length === 1 ? "attachment" : "attachments"}
      </p>
      <ul class="mt-2 space-y-1">
        {#each form.sent.attachments as { caption, id, name } (id)}
          <li>
            {name}
            {#if caption !== ""}<span class="text-green-700"> · {caption}</span>{/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <form method="POST" use:enhance={send} class="space-y-5">
    <label class="label">
      Subject
      <input name="subject" required class="field" />
    </label>

    <label class="label">
      Message
      <textarea name="message" rows="4" class="field"></textarea>
    </label>

    <div>
      <p class="label">Attachments</p>
      <div
        {...dz.rootProps}
        id="attachments-drop"
        class="mt-1 rounded-lg border-2 border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-600 data-[state=dragging]:border-blue-500 data-[state=dragging]:bg-blue-50"
      >
        <input {...dz.inputProps} />
        Drop files here, paste, or
        <button type="button" class="text-button" onclick={dz.open}>browse</button>
        <p class="mt-1 text-xs text-gray-500">PDF or images, up to 10 files of 25 MB each</p>
      </div>
      {#each uploader.rejections as rejection (rejection.id)}
        <p role="alert" class="mt-2 text-sm text-red-600">{rejection.message}</p>
      {/each}
    </div>

    <ul id="attachments-files" class="space-y-3">
      {#each uploader.files as file (file.id)}
        <li
          data-state={file.status}
          class="flex gap-3 rounded-lg border border-gray-200 p-3 data-[state=failed]:border-red-300 data-[state=failed]:bg-red-50"
        >
          {#if file.preview === null}
            <span
              class="flex size-12 shrink-0 items-center justify-center rounded-md bg-gray-100 text-xs font-semibold text-gray-500"
            >
              {extensionOf(file.name)}
            </span>
          {:else}
            <img src={file.preview} alt="" class="size-12 shrink-0 rounded-md object-cover" />
          {/if}

          <div class="min-w-0 flex-1 space-y-2">
            <p class="flex justify-between gap-3 text-sm">
              <span class="truncate font-medium">{file.name}</span>
              <span class="shrink-0 text-gray-500">{sizeOf(file.size)}</span>
            </p>

            <label class="block text-xs text-gray-600">
              Caption (optional)
              <input
                value={file.meta.caption ?? ""}
                placeholder="What does this file show?"
                disabled={!file.editable || file.status === "complete"}
                class="field"
                oninput={(event) =>
                  uploader.setMeta(file.id, { caption: event.currentTarget.value })}
              />
            </label>

            {#if file.status === "uploading"}
              <div
                role="progressbar"
                aria-label={`Uploading ${file.name}`}
                aria-valuenow={file.progress.percent}
                class="h-1.5 overflow-hidden rounded-full bg-gray-100"
              >
                <div
                  class="h-full bg-blue-600 transition-[width]"
                  style:width={`${file.progress.percent}%`}
                ></div>
              </div>
            {/if}

            {#if file.status === "failed"}
              <p role="alert" class="text-sm text-red-600">{file.error.message}</p>
            {/if}

            <p class="flex gap-4">
              {#if file.status === "failed" || file.status === "canceled"}
                <button type="button" class="text-button" onclick={() => uploader.retry(file.id)}>
                  Retry
                </button>
              {/if}
              {#if file.status === "queued" || file.status === "uploading"}
                <button type="button" class="text-button" onclick={() => uploader.cancel(file.id)}>
                  Cancel
                </button>
              {/if}
              <button type="button" class="text-button" onclick={() => uploader.remove(file.id)}>
                Remove
              </button>
            </p>
          </div>
        </li>
      {/each}
    </ul>

    {#if refusal !== null}
      <p id="request-problem" role="alert" class="text-sm text-red-600">{refusal}</p>
    {/if}

    <button type="submit" disabled={sending} class="button">
      {sending ? "Sending…" : "Send request"}
    </button>
  </form>
</section>
