import type { SvelteUploader } from "@puppy/svelte";
import type { Uploader } from "puppy/client";
import { createClient } from "puppy/client";

import type { UploadRouter } from "./router.js";

export const upload = createClient<UploadRouter>({
  url:
    typeof location === "undefined"
      ? "http://127.0.0.1:9/api/upload"
      : "/api/upload",
});

type Store = ReturnType<typeof upload.attachments.uploader>;

export type AttachmentsUploader =
  Store extends Uploader<infer Result, infer Meta, infer Data>
    ? SvelteUploader<Result, Meta, Data>
    : never;
