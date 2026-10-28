import type { DropzoneOptions, DropzoneUploader } from "puppy/dom";
import {
  dropzone as attachDropzone,
  fileInput as attachFileInput,
} from "puppy/dom";
import type { Attachment } from "svelte/attachments";

export { createUploader } from "./uploader.svelte.js";

export const dropzone =
  (
    uploader: DropzoneUploader,
    options: Omit<DropzoneOptions, "required"> = {}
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
