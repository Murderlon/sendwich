export const secret = "a-test-secret-of-at-least-32-bytes";

export const endpoint = "http://localhost/api/upload";

export const png = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

export const jpeg = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

export const pngFile = (name = "me.png", bytes: Uint8Array = png) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });
