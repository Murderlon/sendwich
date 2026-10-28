# React (`@puppy/react`)

## Avatar: one image, auto upload, resize first

```tsx
"use client"
import { useUploader, useDropzone } from "@puppy/react"
import { resizeImage } from "puppy/image"
import type { RouterConfig } from "puppy/server"
import { upload } from "~/lib/upload"
import type { UploadRouter } from "~/server/uploads"

export function AvatarField({ config }: { config?: RouterConfig<UploadRouter>["avatar"] }) {   // from routeConfig() in an RSC parent
  const avatar = useUploader(upload.avatar, {
    config,
    autoUpload: true,
    preview: true,
    transform: resizeImage({ maxWidth: 512, maxHeight: 512, format: "webp" }),
  })
  const dz = useDropzone(avatar, { paste: true, required: true })
  const file = avatar.files[0]                  // maxFiles: 1, so a new drop replaces it

  return (
    <>
      <div {...dz.rootProps} className="avatar-drop">        {/* role, tabIndex, keyboard, data-state included */}
        <input {...dz.inputProps} />                        {/* no name: the raw File is never posted */}
        {file?.preview ? <img src={file.preview} alt="" /> : <span>Drop a photo or press Enter</span>}
        {file?.status === "uploading" && <progress value={file.progress.percent} max={100} />}
      </div>
      {file?.status === "failed" && <button type="button" onClick={() => avatar.retry(file.id)}>Retry</button>}
      {avatar.rejections.map((r) => <p key={r.id} role="alert">{r.message}</p>)}
      {avatar.refs.map((ref) => <input key={ref} type="hidden" name="avatar" value={ref} />)}
      <button disabled={avatar.status === "busy"}>Save</button>   {/* useFormStatus tracks the save, not the upload */}
    </>
  )
}
```

## Persist on submit with a server action

```tsx
// page.tsx (server component)
<form action={saveProfile}>
  <AvatarField config={routeConfig(uploadRouter).avatar} />    {/* renders its own Save button */}
</form>
```

```ts
// actions.ts
"use server"
export async function saveProfile(form: FormData) {
  const session = await requireSession()
  const avatar = await uploadRouter.files.avatar.verify(form.get("avatar"))
  if (avatar.claims.userId !== session.userId) throw forbidden()
  await db.user.update({ where: { id: session.userId }, data: { avatarKey: avatar.key } })
}
```

## Attachments: a list, per-file captions, upload then save

```tsx
"use client"
export function TicketAttachments({ ticketId }: { ticketId: string }) {
  const uploader = useUploader(upload.attachments, { input: { ticketId } })   // typed and required
  const dz = useDropzone(uploader)

  return (
    <form action={async () => {
      const { completed, failed, error } = await uploader.upload()
      if (error || failed.length || !completed.length) return     // keep the list, errors and retry state
      await saveAttachments(ticketId, completed.map((f) => f.ref))
      uploader.reset()                                              // only after the save succeeded
    }}>
      <div {...dz.rootProps}><input {...dz.inputProps} /> Drop files or press Enter to browse</div>
      <ul>
        {uploader.files.map((f) => (
          <li key={f.id} data-state={f.status}>
            {f.name}
            <input value={f.meta.caption ?? ""} onChange={(e) => uploader.setMeta(f.id, { caption: e.target.value })} />
            {f.status === "uploading" && `${f.progress.percent}%`}
            {f.status === "failed" && <span role="alert">{f.error.message}</span>}
            <button type="button" onClick={() => uploader.remove(f.id)}>Remove</button>
          </li>
        ))}
      </ul>
      {uploader.error && <p role="alert">{uploader.error.message}</p>}
      <button disabled={uploader.status === "busy" || uploader.files.length === 0}>Upload and save</button>
      <p>{uploader.progress.percent}% · {formatEta(uploader.progress.eta)}</p>
    </form>
  )
}
```

## Shape of the hooks

```ts
useUploader(route, options) → BoundUploader<Result, Meta> = UploaderSnapshot & {    // from puppy/client, shared by all bindings
  add, remove, retry, cancel, setMeta, upload, reset, dismissRejection,               // stable identities
  getSnapshot, subscribe                                                              // the store's read side, never destroy
}
useDropzone(uploader, { paste?, required?, disabled?, noClick? }) → ReactDropzone { rootProps, inputProps, isDragging, open }
// paste: true listens on the document; disabled turns paste and open off
```

**Pros**
- Hooks take the shared route handle (`upload.avatar`). There's no React-specific setup file and no `generateReactHelpers<Router>()`.
- `useUploader` returns `BoundUploader` from `puppy/client`, the same type Vue and Svelte return, so a helper typed against it works with every binding.
- `useUploader` is `useSyncExternalStore` over the vanilla store, with a matching empty server snapshot. The store is created lazily on first subscribe, so StrictMode's mount-unmount-mount never leaves a destroyed store.
- Option changes (a new `ticketId` prop) are picked up at upload time, with no dependency array.
- Prop getters are the react-dropzone pattern React devs already know. They include the ARIA role, `data-state` and keyboard handling. The one rule is to keep buttons outside a clickable root, or use `noClick` and render your own button.
- Refs render as repeated hidden inputs, which round-trip through `FormData.getAll` and `verifyAll`.
- Narrowing on `f.status` gives typed `progress`, `error` and `result`.

**Cons**
- The store lives in the component. Navigating away mid-upload aborts it, unless you create the uploader at module scope or hoist it into context.
- Progress emits at most every 100 ms, and the whole list re-renders on each tick. Large lists need memoized rows.
- Headless only: a first-time user writes the full markup. Prebuilt components come post-MVP.

**Alternatives**
- `<Uploader route={upload.avatar}>{(state) => …}</Uploader>` render prop. Same power, more nesting.
- A `PuppyProvider` with a global store so uploads survive navigation (uppy's model). Better for "background uploads", more setup for the common case.
- `useUploaderSelector(uploader, (s) => s.progress)` for fine-grained re-renders. Deferred, because the core throttle covers most lists.
