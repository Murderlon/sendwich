import type { DropzoneOptions, DropzoneUploader } from "puppy/dom";
import {
  dropzone as attachDropzone,
  fileInput as attachFileInput,
} from "puppy/dom";
import type { Attachment } from "svelte/attachments";

export type { SvelteUploader } from "./uploader.svelte.js";

export { createUploader } from "./uploader.svelte.js";

export interface SvelteDropzoneOptions extends Omit<
  DropzoneOptions,
  "required"
> {
  readonly paste?: boolean;
}

export const dropzone =
  (
    uploader: DropzoneUploader,
    options: SvelteDropzoneOptions = {}
  ): Attachment<HTMLElement> =>
  (element) =>
    attachDropzone(element, uploader, options);

export const fileInput =
  (
    uploader: DropzoneUploader,
    options: Pick<DropzoneOptions, "disabled" | "required"> = {}
  ): Attachment<HTMLInputElement> =>
  (element) =>
    attachFileInput(element, uploader, options);
