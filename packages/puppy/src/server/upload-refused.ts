export class UploadRefusedError extends Error {
  readonly code: "forbidden" | "expired" | "not_found" | "conflict";

  constructor(code: UploadRefusedError["code"], message: string) {
    super(message);
    this.name = "UploadRefusedError";
    this.code = code;
  }
}
