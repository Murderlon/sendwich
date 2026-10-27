# Architecture: the DOM layer (P12)

`puppy/dom` turns drag and drop, the file picker and paste into `uploader.add` calls. It keeps no upload state. Every framework binding (P13 to P15) and the vanilla functions read the same controller, so the dropzone contract in `research/03-api/04-client-vanilla.md` holds once.

## Shape

`createDropzone(uploader, options)` returns a controller with two halves: data that changes, and behavior that does not.

```ts
type DropState = "idle" | "dragging" | "disabled"

interface DropzoneOptions { noClick?: boolean; disabled?: boolean; required?: boolean }

interface DropzoneSnapshot {
  state: DropState
  root: { "data-state": DropState; role?: "button"; tabIndex?: 0 }
  input: { type: "file"; accept: string; multiple: boolean; required: boolean; tabIndex: -1; style: VisuallyHidden }
}

interface Dropzone {
  getSnapshot(): DropzoneSnapshot                   // same object until something in it changes
  subscribe(listener: () => void): () => void       // drag changes and uploader changes
  root: { dragenter; dragover; dragleave; drop; click?; keydown? }   // native event handlers, stable
  input: { change }                                 // native event handler, stable
}
```

The snapshot uses DOM property names (`tabIndex`, `multiple`, a camelCase `style` object), which React props, Vue `v-bind` and `element[name] = value` all accept. `role` and `tabIndex` exist only on click roots. `click` and `keydown` exist only on click roots. With `noClick` the root is a drop target with `data-state`, nothing more.

The input attributes come from the uploader: `accept` is `uploader.sourceAccept`, else the route config's patterns, joined with commas; `multiple` is `maxFiles !== 1`; `required` is the `required` option while the uploader lists no file. Before the config loads, `accept` is empty and `multiple` is true.

The handlers take native events. A binding forwards them (`onDragEnter: (e) => root.dragenter(e.nativeEvent)` in React, `onDragenter: root.dragenter` in Vue). Svelte and vanilla call `addEventListener`.

## Drag state machine

The controller keeps one number, the drag depth. `state` is derived from it and the `disabled` option.

| From | Event | To |
| --- | --- | --- |
| any | `disabled: true` | `disabled`, every handler is inert |
| `idle` | `dragenter` carrying files | `dragging`, depth 1 |
| `dragging` | `dragenter` on a child | `dragging`, depth + 1 |
| `dragging` | `dragleave` | depth - 1, `idle` at 0 |
| `dragging` | `drop` | `idle`, depth 0, files added |

`dragover` carrying files calls `preventDefault` so the browser allows the drop. A drag of text or links never enters `dragging`.

## Picker

`openPicker(uploader)` creates a detached `<input type="file">` with the current `accept` and `multiple`, clicks it, and adds what the user picks. The root's click and Enter or Space call it, and a binding's `open` is the same call. The rendered input is not the picker. Its jobs are the browser's `required` check, which needs a focusable input in the form, and its own `change` for a `<label>` that targets it. Its value is cleared after each change, so `required` follows the uploader alone.

## Folder drops

The drop handler reads `webkitGetAsEntry()` and `getAsFile()` from every item while the event runs, because the browser empties the `DataTransfer` afterwards. Plain files are added as they are. Directories are walked with `readEntries` until it returns an empty batch, and each file inside becomes `{ file, relativePath }` with the entry's path without its leading slash, the same format as `webkitRelativePath`. The walk is an Effect. An entry the browser refuses to read is skipped. One drop is one `add` call, so `maxFiles` and the rejections apply to the whole drop.

## Paste

`paste(target, uploader)` listens for `paste` on a document or element and adds `clipboardData.files`. A paste without files keeps its default, so pasting text still works.

## Vanilla attachments

`dropzone(element, uploader, options)` and `fileInput(element, uploader, options)` build a controller, add its handlers to the element, write the snapshot's attributes on every change, and return a cleanup. The cleanup removes every listener, unsubscribes from the uploader and removes the attributes it wrote. `paste` returns the same kind of cleanup.

## Beyond `research/03-api/`

- `createDropzone` and `openPicker` are public, so the bindings and a vanilla `noClick` button share them.
- `dropzone` and `fileInput` take an optional third argument with the options `useDropzone` takes.
- `uploader.add` also takes `{ file, relativePath }`, and `uploader.sourceAccept` exposes the option.
