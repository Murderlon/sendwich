import type { DropzoneOptions, DropzoneUploader } from "puppy/dom";
import {
  dropzone as attachDropzone,
  fileInput as attachFileInput,
  paste,
} from "puppy/dom";
import type { Attachment } from "svelte/attachments";

export type { SvelteUploader } from "./uploader.svelte.js";

export { createUploader } from "./uploader.svelte.js";

export interface DropzoneAttachmentOptions extends Omit<
  DropzoneOptions,
  "required" | "signal"
> {
  readonly paste?: boolean;
}

export const dropzone =
  (
    uploader: DropzoneUploader,
    { paste: pastes = false, ...options }: DropzoneAttachmentOptions = {}
  ): Attachment<HTMLElement> =>
  (element) => {
    const stopDrop = attachDropzone(element, uploader, options);

    const stopPaste =
      pastes && options.disabled !== true ? paste(element, uploader) : null;

    return () => {
      stopDrop();
      stopPaste?.();
    };
  };

export const fileInput =
  (
    uploader: DropzoneUploader,
    options: Pick<DropzoneOptions, "disabled" | "required"> = {}
  ): Attachment<HTMLInputElement> =>
  (element) =>
    attachFileInput(element, uploader, options);
