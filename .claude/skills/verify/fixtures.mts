import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

const root = path.resolve(process.argv[2] ?? "files");

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  const sum = Buffer.alloc(4);

  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));

  return Buffer.concat([length, body, sum]);
};

const png = (size: number, pixel: (index: number) => Buffer) => {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);

  const rows = Array.from({ length: size }, (_row, row) =>
    Buffer.concat([
      Buffer.from([0]),
      ...Array.from({ length: size }, (_column, column) =>
        pixel(row * size + column)
      ),
    ])
  );

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

const solid = (red: number, green: number, blue: number) =>
  png(64, () => Buffer.from([red, green, blue]));

const files = {
  "a.png": solid(220, 40, 40),
  "b.png": solid(40, 160, 60),
  "big.pdf": randomBytes(64 * 1024 * 1024),
  "big.png": png(256, () => randomBytes(3)),
  "c.png": solid(40, 80, 220),
  "doc.pdf": Buffer.from("%PDF-1.4\n%%EOF\n"),
  "multipart.bin": randomBytes(11 * 1024 * 1024),
  "single.txt": Buffer.from("hello sendwich\n"),
  "trip/beach.png": solid(240, 200, 80),
  "trip/day2/hotel.png": solid(120, 60, 160),
};

for (const [name, bytes] of Object.entries(files)) {
  const file = path.join(root, name);

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  console.log(`${name} ${bytes.length}`);
}
