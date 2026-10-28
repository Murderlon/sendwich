# Vue 3 (`@puppy/vue`)

```vue
<script setup lang="ts">
import { useUploader, useDropzone } from "@puppy/vue"
import { resizeImage } from "puppy/image"
import type { RouterConfig } from "puppy/server"
import { upload } from "~/lib/upload"
import type { UploadRouter } from "~/server/uploads"

const props = defineProps<{ ticketId: string; config?: RouterConfig<UploadRouter>["attachments"] }>()

const uploader = useUploader(upload.attachments, {
  config: props.config,                              // from routeConfig() in a Nuxt server route / useFetch
  input: () => ({ ticketId: props.ticketId }),       // MaybeRefOrGetter, stays reactive
  preview: true,
  transform: resizeImage({ maxWidth: 2048 }),
})
const { rootProps, inputProps, open } = useDropzone(uploader, { paste: true, noClick: true })   // root contains a button
</script>

<template>
  <div v-bind="rootProps">                           <!-- noClick: drop target + data-state, no role -->
    <input v-bind="inputProps" />
    Drop files or <button type="button" @click="open">browse</button>
  </div>

  <ul>
    <li v-for="f in uploader.files" :key="f.id" :data-state="f.status">
      <img v-if="f.preview" :src="f.preview" alt="" />
      {{ f.name }}
      <input
        :value="f.meta.caption ?? ''"
        @input="uploader.setMeta(f.id, { caption: ($event.target as HTMLInputElement).value })"
      />
      <progress v-if="f.status === 'uploading'" :value="f.progress.percent" max="100" />
      <button v-if="f.status === 'failed'" @click="uploader.retry(f.id)">Retry</button>
      <button @click="uploader.remove(f.id)">Remove</button>
    </li>
  </ul>

  <p v-for="r in uploader.rejections" :key="r.id" role="alert">{{ r.message }}</p>
  <input v-for="ref in uploader.refs" :key="ref" type="hidden" name="attachments" :value="ref" />
  <button :disabled="uploader.status === 'busy'" @click="uploader.upload()">Upload</button>
</template>
```

Shape:

```ts
useUploader(route, options) → BoundUploader<Result, Meta>, reactive: UploaderSnapshot & {
  add, remove, retry, cancel, setMeta, upload, reset, dismissRejection,
  getSnapshot, subscribe                               // the store's read side, never destroy
}
useDropzone(uploader, opts) → VueDropzone { rootProps: ComputedRef, inputProps: ComputedRef, isDragging: ComputedRef<boolean>, open }
// uploader: a DropzoneUploader, anything with add, getSnapshot and subscribe, so a module-scope uploader works too
// paste: true listens on the document; disabled turns paste and open off
```

Nuxt uses the same composables. A later `@puppy/nuxt` module could auto-import them and register `server/api/upload.ts`.

**Pros**
- Same route handle and option names as React, so docs and examples translate one to one.
- `input` accepts a getter or ref, which is the Vue-native way to stay reactive to props.
- The `reactive` return means `uploader.files` works in templates without `.value`.
- The store keeps files in a `shallowRef` and swaps them immutably, so progress ticks don't trigger deep reactivity.
- `v-bind="rootProps"` keeps the dropzone headless, and the dropzone contract matches React and Svelte.

**Cons**
- A reactive return can't be destructured (`const { files } = uploader` loses reactivity). puppy warns about this in dev mode, but it remains a common Vue footgun.
- Template event typing needs the `HTMLInputElement` cast under `vue-tsc` strict templates.

**Alternatives**
- Return refs (`{ files, status, progress }`). Destructurable, but needs `.value` in script. Codex leaned this way, and both reviewers accept either.
- A renderless `<Uploader v-slot="{ files }">` component. Familiar to Vue 2 users, but adds a template layer.
