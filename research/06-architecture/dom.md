# Architecture: the DOM layer (P12)

`puppy/dom` turns drag and drop, the file picker and paste into `uploader.add` calls. It keeps no upload state. Every framework binding (P13 to P15) and the vanilla functions read the same controller, so the dropzone contract in `research/03-api/04-client-vanilla.md` holds once.

## Shape

`createDropzone(uploader, options)` returns a controller with two halves: data that changes, and behavior that does not.

```ts
type DropState = "idle" | "dragging" | "disabled"

interface DropzoneOptions { noClick?: boolean; disabled?: boolean; required?: boolean; signal?: AbortSignal }

interface DropzoneSnapshot {
  state: DropState
  root: { "data-state": DropState; role?: "button"; tabIndex?: 0 }
  input: { type: "file"; accept: string; multiple: boolean; required: boolean; disabled: boolean; tabIndex: -1; style: VisuallyHidden }
}

interface DragEventLike { dataTransfer: DataTransfer | null; preventDefault(): void }
interface KeyEventLike { key: string; target: EventTarget | null; currentTarget: EventTarget | null; preventDefault(): void }
interface ChangeEventLike { target: EventTarget | null }

interface Dropzone {
  getSnapshot(): DropzoneSnapshot                   // same object until something in it changes
  subscribe(listener: () => void): () => void       // drag changes and uploader changes
  root: { dragenter; dragover; dragleave; drop; click?; keydown?; keyup? }   // stable handlers
  input: { change }                                 // stable handler
  open(): void                                      // the picker, unless disabled; ends with the signal
}
```

The snapshot uses DOM property names (`tabIndex`, `multiple`, a camelCase `style` object), which React props, Vue `v-bind` and `element[name] = value` all accept. `role` and `tabIndex` exist only on click roots. `click`, `keydown` and `keyup` exist only on click roots. With `noClick` the root is a drop target with `data-state`, nothing more. `input.disabled` is the `disabled` option.

The input attributes come from the uploader: `accept` is `uploader.sourceAccept`, else the route config's patterns, joined with commas; `multiple` is `maxFiles !== 1`; `required` is the `required` option while the uploader lists no file. Before the config loads, `accept` is empty and `multiple` is true.

The handlers take structural event types that a native event and a React synthetic event both satisfy. A binding passes its framework's event directly (`onDragEnter: root.dragenter` in React, `onDragenter: root.dragenter` in Vue). Svelte and vanilla call `addEventListener`. Do not pass React's `e.nativeEvent`: React listens at its mount node, so the native `currentTarget` is that node, not the root, and the keyboard check below never matches.

Enter opens the picker on `keydown`. Space opens it on `keyup`, like a native button, and its `keydown` only calls `preventDefault` so the page does not scroll. The `keyup` opens only after a Space `keydown` on the root itself, like a native button. Both act only when the key event's `target` is its `currentTarget`, so a key on a focusable child stays the child's.

While `disabled` is set, `input.change` adds nothing and clears the input's value.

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

`openPicker(uploader, { signal })` appends a visually hidden `<input type="file">` with the current `accept` and `multiple` to `document.body`, clicks it, and adds what the user picks. The input stays in the document while the dialog is open, because a detached input can be garbage-collected before the user picks (Chromium, WebKit bug 201289). It is removed on `change`, on `cancel`, or when `signal` aborts; after an abort, a pick adds nothing. The picker's own click stops at the picker, so a dropzone on `document.body` or any ancestor never reopens it. A browser that refuses an open (no user activation, or a second open while a dialog shows) fires neither `change` nor `cancel`, so that hidden, unnamed input stays until the signal aborts. The root's click, Enter and Space call it. The controller's `open()` makes the same call unless the dropzone is disabled, and a binding's `open` is `open()`. A binding attaches paste only while the dropzone is enabled. The rendered input is not the picker. Its jobs are the browser's `required` check, which needs a focusable input in the form, and its own `change` for a `<label>` that targets it. Its value is cleared after each change, so `required` follows the uploader alone.

## Folder drops

The drop handler reads `webkitGetAsEntry()` and `getAsFile()` from every item while the event runs, because the browser empties the `DataTransfer` afterwards. Plain files are added as they are. Directories are walked with `readEntries` until it returns an empty batch, and each file inside becomes `{ file, relativePath }` with the entry's path without its leading slash, the same format as `webkitRelativePath`. The walk is an Effect. An entry the browser refuses to read is skipped. One drop is one `add` call, so `maxFiles` and the rejections apply to the whole drop.

## Paste

`paste(target, uploader)` listens for `paste` on a document or element and adds `clipboardData.files`. A paste without files keeps its default, so pasting text still works.

## Vanilla attachments

`dropzone(element, uploader, options)` and `fileInput(element, uploader, options)` build a controller, add its handlers to the element, write the snapshot's attributes on every change, and return a cleanup. The cleanup removes every listener, unsubscribes from the uploader, and restores each attribute it wrote to its value before the attach (`role`, `tabindex` and `data-state` on the root; `type`, `accept`, `multiple`, `required`, `disabled`, `tabindex` and `style` on the input). The `dropzone` cleanup also ends a picker its root opened, so a file chosen afterwards is not added. `paste` returns the same kind of cleanup.

## Beyond `research/03-api/`

- `createDropzone` and `openPicker` are public, so the bindings and a vanilla `noClick` button share them.
- `dropzone` and `fileInput` take an optional third argument with the options `useDropzone` takes. `fileInput` takes `required` and `disabled`.
- `openPicker` takes an optional `{ signal }` that ends the picker, and `createDropzone` takes the same `signal` for the pickers its root opens. A binding aborts it on unmount; `dropzone()` aborts it in its cleanup.
- The handlers take structural event types, and the root has a `keyup` handler.
- `uploader.add` also takes `{ file, relativePath }`, and `uploader.sourceAccept` exposes the option.
