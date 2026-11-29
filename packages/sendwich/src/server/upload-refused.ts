type RefusedCode = "forbidden" | "expired" | "not_found" | "conflict";

const refusedMessages: Readonly<Record<RefusedCode, string>> = {
  conflict: "This file was replaced by another upload. Upload it again.",
  expired: "This upload expired before it was saved. Upload the file again.",
  forbidden: "This upload could not be saved. Upload the file again.",
  not_found:
    "This upload has not finished. Wait for it to finish, or upload the file again.",
};

export class UploadRefusedError extends Error {
  readonly code: RefusedCode;
  readonly detail: string;

  constructor(code: RefusedCode, detail: string) {
    super(refusedMessages[code]);
    this.name = "UploadRefusedError";
    this.code = code;
    this.detail = detail;
  }
}
