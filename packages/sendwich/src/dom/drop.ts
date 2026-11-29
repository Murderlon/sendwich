import * as Effect from "effect/Effect";
import type { DroppedFile } from "sendwich/client";

const isDirectory = (
  entry: FileSystemEntry
): entry is FileSystemDirectoryEntry => entry.isDirectory;

const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry =>
  entry.isFile;

const readBatch = (reader: FileSystemDirectoryReader) =>
  Effect.callback<readonly FileSystemEntry[]>((resume) => {
    reader.readEntries(
      (entries) => {
        resume(Effect.succeed(entries));
      },
      () => {
        resume(Effect.succeed([]));
      }
    );
  });

const readAll = (
  reader: FileSystemDirectoryReader
): Effect.Effect<readonly FileSystemEntry[]> =>
  readBatch(reader).pipe(
    Effect.filterOrElse(
      (batch) => batch.length === 0,
      (batch) => Effect.map(readAll(reader), (rest) => [...batch, ...rest])
    )
  );

const fileOf = (entry: FileSystemFileEntry) =>
  Effect.callback<readonly DroppedFile[]>((resume) => {
    entry.file(
      (file) => {
        resume(
          Effect.succeed([{ file, relativePath: entry.fullPath.slice(1) }])
        );
      },
      () => {
        resume(Effect.succeed([]));
      }
    );
  });

const walk = (
  entry: FileSystemEntry
): Effect.Effect<readonly DroppedFile[]> => {
  if (isDirectory(entry)) {
    return readAll(entry.createReader()).pipe(
      Effect.flatMap((children) => Effect.all(children.map(walk))),
      Effect.map((nested) => nested.flat())
    );
  }

  return isFile(entry) ? fileOf(entry) : Effect.succeed([]);
};

export const droppedFiles = (transfer: DataTransfer) => {
  const items = [...transfer.items].flatMap((item) =>
    item.kind === "file"
      ? [{ entry: item.webkitGetAsEntry(), file: item.getAsFile() }]
      : []
  );

  return Effect.all(
    items.map(
      ({ entry, file }): Effect.Effect<readonly (File | DroppedFile)[]> =>
        entry !== null && isDirectory(entry)
          ? walk(entry)
          : Effect.succeed(file === null ? [] : [file])
    )
  ).pipe(Effect.map((nested) => nested.flat()));
};
