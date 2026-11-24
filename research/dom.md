# The DOM layer

`puppy/dom` turns drag and drop, the file picker and paste into `uploader.add` calls. It keeps no upload state. Every framework binding and the vanilla functions read the same controller, so the dropzone behavior is written once.

## Shape

`createDropzone(uploader, options)` returns a controller with two halves: data that changes, and behavior that does not. The controller reads `options` each time the snapshot or a handler needs it, so a binding passes one object whose fields always hold the current props, and the controller and its open pickers live as long as the binding stays mounted. Every binding attaches every handler and lets the controller decide whether one acts, so an option that changes after mount needs no new listener. React reads its latest props, Vue calls `toValue` on each option, and Svelte calls the options getter.

```ts
type DropState = "idle" | "dragging" | "disabled"

interface DropzoneOptions { noClick?: boolean; disabled?: boolean; required?: boolean; paste?: boolean }

interface DropzoneSnapshot {
  state: DropState
  root: { "data-state": DropState; role?: "button"; tabIndex?: 0 }
  input: { type: "file"; accept: string; multiple: boolean; required: boolean; disabled: boolean; tabIndex: -1; style: VisuallyHidden }
}

interface DragEventLike { dataTransfer: DataTransfer | null; preventDefault(): void }
interface KeyEventLike { key: string; target: EventTarget | null; currentTarget: EventTarget | null; preventDefault(): void }
interface ChangeEventLike { target: EventTarget | null }
interface PasteEventLike { clipboardData: DataTransfer | null; defaultPrevented: boolean; preventDefault(): void }

interface Dropzone {
  getSnapshot(): DropzoneSnapshot                   // same object until something in it changes
  subscribe(listener: () => void): () => void       // drag changes and uploader changes; the last unsubscribe ends the pickers
  root: { dragenter; dragover; dragleave; drop }    // stable drop handlers, on every root
  pick: { click; keydown; keyup }                   // stable picker handlers, inert with noClick
  input: { change }                                 // stable handler
  paste(event: PasteEventLike): void                // adds clipboard files, inert without paste or while disabled
  open(): void                                      // the picker, unless disabled
}
```

The snapshot uses DOM property names (`tabIndex`, `multiple`, a camelCase `style` object), which React props, Vue `v-bind` and `element[name] = value` all accept. `role` and `tabIndex` exist only on click roots. The `pick` handlers do nothing while `noClick` or `disabled` is set. The bindings attach them to every root, and `dropzone()`, whose options are fixed, attaches them only to a click root. With `noClick` the root is a drop target with `data-state`, nothing more. `input.disabled` is the `disabled` option. The snapshot is the same object until one of its values changes, including an option.

The input attributes come from the uploader's snapshot: `accept` is the uploader's `source.accept` option, else the `accept` patterns declared on `httpUpload`, joined with commas; `multiple` is `maxFiles !== 1`; `required` is the `required` option while the uploader lists no file.

The handlers take structural event types that a native event and a React synthetic event both satisfy. A binding passes its framework's event directly: `onDragEnter: root.dragenter` and `onClick: pick.click` in React, `onDragenter` in Vue, and lowercase `ondragenter` in Svelte, whose spread wires only lowercase `on` props. Svelte's spread turns a `style` object into `[object Object]`, so its `inputProps` carry `style` as a CSS string. Svelte delegates `click`, `keydown` and `keyup` to the document and sets `currentTarget` to the root while it calls the handler, so the keyboard check below holds. Vanilla calls `addEventListener`. Do not pass React's `e.nativeEvent`: React listens at its mount node, so the native `currentTarget` is that node, not the root, and the keyboard check below never matches.

Enter opens the picker on `keydown`. Space opens it on `keyup`, like a native button, and its `keydown` only calls `preventDefault` so the page does not scroll. The `keyup` opens only after a Space `keydown` on the root itself, like a native button. Both act only when the key event's `target` is its `currentTarget`, so a key on a focusable child stays the child's. A click opens the picker unless it comes from a link, button, form field, label, `summary` or `role=button` element inside the root, so a Retry or Remove button in the zone keeps its own click. `pick.click()` called without an event opens the picker.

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

`openPicker(uploader, { signal })` appends a visually hidden `<input type="file">` with the current `accept` and `multiple` to `document.body`, clicks it, and adds what the user picks. The input stays in the document while the dialog is open, because a detached input can be garbage-collected before the user picks (Chromium, WebKit bug 201289). It is removed on `change`, on `cancel`, or when `signal` aborts; after an abort, a pick adds nothing. The picker's own click stops at the picker, so a dropzone on `document.body` or any ancestor never reopens it. A browser that refuses an open (no user activation, or a second open while a dialog shows) fires neither `change` nor `cancel`, so that hidden, unnamed input stays until the signal aborts. The controller's `open()` calls it unless the dropzone is disabled, and a pick that arrives while the dropzone is disabled adds nothing, like a `change` on the rendered input. The picker stays open across option changes, so `useDropzone(uploader, { disabled: uploader.status === "uploading" })` keeps a selection made after the upload ends. and the root's click, Enter and Space call `open()`, as does a binding's `open`. The controller passes its own signal, which it aborts when its last subscription ends and replaces on the next subscribe. Each `subscribe` call is its own subscription, so one listener subscribed twice keeps the pickers until both end. Every binding and `dropzone()` subscribe while mounted, so unmount ends every picker the dropzone opened and React StrictMode's unsubscribe and resubscribe leave `open()` working. The rendered input is not the picker. Its jobs are the browser's `required` check, which needs a focusable input in the form, and its own `change` for a `<label>` that targets it. Its value is cleared after each change, so `required` follows the uploader alone.

## Folder drops

The drop handler reads `webkitGetAsEntry()` and `getAsFile()` from every item while the event runs, because the browser empties the `DataTransfer` afterwards. Plain files are added as they are. Directories are walked with `readEntries` until it returns an empty batch, and each file inside becomes `{ file, relativePath }` with the entry's path without its leading slash, the same format as `webkitRelativePath`. The walk is an Effect. An entry the browser refuses to read is skipped. One drop is one `add` call, so `maxFiles` and the rejections apply to the whole drop.

## Paste

The controller's `paste` handler adds `clipboardData.files` and calls `preventDefault` only when the clipboard holds files, so pasting text still works. It does nothing without `paste: true`, while the dropzone is disabled, or when the event is already `defaultPrevented`. Every binding and `dropzone()` attach it to the root, so a zone takes only a paste whose target is inside it, and two zones on one page never both take one. The `defaultPrevented` check keeps an outer zone, or a page-wide `paste(document, uploader)`, from adding a file that an inner zone or an editor already took.

The browser picks the paste target. Chromium targets the focused element. Firefox targets the selection, so a paste after a click in the zone or in a text field inside it reaches the zone, but a paste after a keyboard user tabs to the zone root or a button inside it targets the old selection or `body` (measured with Playwright Ctrl+V, Chromium and Firefox; WebKit unmeasured). uppy's Dashboard and uploadthing cover that case with a document listener that checks `document.activeElement` against the root. puppy does not yet, because React and Vue would need a `ref` in `rootProps` to know the root element. Adding one later is additive.

`paste(target, uploader)` is the standalone form: it listens on a document or element with the same rule and no `disabled`. `paste(document, uploader)` takes a paste anywhere on the page.

## Vanilla attachments

`dropzone(element, uploader, options)` and `fileInput(element, uploader, options)` build a controller, add its handlers to the element, write the snapshot's attributes on every change, and return a cleanup. The cleanup removes every listener, unsubscribes from the uploader, and restores each attribute it wrote to its value before the attach (`role`, `tabindex` and `data-state` on the root; `type`, `accept`, `multiple`, `required` and `disabled` on the input). `fileInput` leaves the input's look and tab order to the page, so a visible picker stays visible and keeps its place in the tab order. The `dropzone` cleanup unsubscribes the controller's last listener, which ends a picker its root opened, so a file chosen afterwards is not added. `paste` returns the same kind of cleanup.

## Public pieces worth knowing

- `createDropzone` and `openPicker` are public, so the bindings and a vanilla `noClick` button share them.
- `dropzone` takes an optional third argument with `paste`, `disabled` and `noClick`. `fileInput` takes `required` and `disabled`.
- `openPicker` takes an optional `{ signal }` that ends the picker, for a standalone button. `createDropzone` takes no signal: the controller ends its own pickers when its last subscriber leaves.
- The handlers take structural event types, the root's picker handlers sit in `pick`, and `pick` has a `keyup` handler.
- `uploader.add` also takes `{ file, relativePath }`.
