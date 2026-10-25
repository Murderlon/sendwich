# Client processing: previews and resize/compress (`puppy/image`)

## Previews

```ts
upload.gallery.uploader({ preview: true })                    // object URL for images, revoked on remove/destroy
upload.gallery.uploader({ preview: { size: 320 } })           // downscaled, EXIF-rotated thumbnail, made in a worker
// file.preview: string | null   (null for non-images, or while generating)
```

## Resize and compress before upload

```ts
import { resizeImage } from "puppy/image"

transform: resizeImage({
  maxWidth: 2048,
  maxHeight: 2048,
  quality: 0.85,
  format: "webp",                    // "keep" (default) | "jpeg" | "webp"
  unsupportedFormat: "keep",         // browser can't encode webp: "keep" the original, or "error"
  skipIf: (file) => file.type === "image/gif",
})
// Emits the type the encoder actually produced (canvas.toBlob silently falls back to PNG).
// Keeps the original when no resize was needed and re-encoding made it larger. A required resize always applies.
```

Custom or chained transforms:

```ts
transform: [
  resizeImage({ maxWidth: 1600 }),
  async (file) => new File([await stripExif(file)], file.name, { type: file.type }),
]
// (file: File, { signal }) => File | Blob | Promise<File | Blob>
// A returned Blob becomes a File with the real type and a matching extension. Local id and meta are kept.
// A throw puts the file in "failed" with code "transform". Non-images pass through resizeImage untouched.
```

**Pros**
- One `transform` slot covers resize, compression, EXIF stripping and HEIC conversion. It's a plain function, with no plugin class, id, or type string.
- Type and size are checked on the transformed file, so the limits mean what lands on the server.
- `preview: true` is free (an object URL). `{ size }` is opt-in for long lists where full-size images would blow memory.
- `puppy/image` is a separate subpath, so apps without images ship zero canvas code.
- Honest output types and the "keep if larger, unless a resize was needed" rule avoid two classic canvas traps.

**Cons**
- Re-encoding drops EXIF (orientation, GPS). That's good for privacy, but it surprises photographers, so a `keepMetadata` option should come later.
- Canvas encoding of 40 MP photos on low-end phones is slow and memory-hungry. A worker with `OffscreenCanvas` helps, but browser support for encoding varies.
- AVIF is left out of `format` because browser canvas encoding support for it is uneven.

**Alternatives**
- uppy-style `Compressor` and `ThumbnailGenerator` plugins. Easier to discover as named features, but class plugins are what puppy is moving away from.
- Server-side resizing (sharp) in `onUploaded`. Exact, but it costs upload bandwidth and server CPU. Users can still do it, and it needs no puppy API.
