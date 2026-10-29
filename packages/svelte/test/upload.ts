import type { BoundUploader, Uploader } from "puppy/client";
import { httpUpload } from "puppy/client";

export interface FixtureProps {
  readonly ticketId: string;
  readonly disabled?: boolean;
}

export const attachments = httpUpload<
  unknown,
  { readonly caption?: string },
  { readonly ticketId: string }
>({
  accept: ["image/*", "application/pdf"],
  fields: ({ input, meta }) => ({
    caption: meta.caption ?? "",
    ticketId: input.ticketId,
  }),
  maxFiles: 10,
  maxSize: "32MB",
  url: "/api/upload",
});

type Store = ReturnType<typeof attachments.uploader>;

export type AttachmentsUploader =
  Store extends Uploader<infer Result, infer Meta, infer Proof>
    ? BoundUploader<Result, Meta, Proof>
    : never;
