import { httpUpload } from "puppy/client";

export const avatar = httpUpload({
  accept: ["image/*"],
  maxFiles: 1,
  maxSize: "4MB",
  url: "/api/upload",
});

export const attachments = httpUpload<
  unknown,
  { readonly caption?: string },
  { readonly ticketId: string }
>({
  accept: ["application/pdf", "image/*"],
  fields: ({ input, meta }) => ({
    caption: meta.caption ?? "",
    ticketId: input.ticketId,
  }),
  maxFiles: 10,
  maxSize: "100MB",
  url: "/api/upload",
});
