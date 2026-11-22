"use client";

import { useDropzone, useUploader } from "@puppy/react";
import type { CompletedFileOf } from "puppy/client";
import { resizeImage } from "puppy/image";

import { avatar } from "../lib/upload";

export type SavedAvatar = CompletedFileOf<typeof avatar>;

export const AvatarField = ({
  saved,
}: {
  readonly saved: SavedAvatar | null;
}) => {
  const uploader = useUploader(avatar, {
    autoUpload: true,
    files: saved === null ? [] : [saved],
    preview: true,
    transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
  });

  const dz = useDropzone(uploader, { paste: true });
  const [file] = uploader.files;
  const preview = file?.preview ?? null;

  return (
    <>
      <div {...dz.rootProps} className="avatar-drop">
        <input {...dz.inputProps} />
        {preview === null ? (
          <span>Drop a photo or press Enter</span>
        ) : (
          <img src={preview} alt="" />
        )}
        {file?.status === "uploading" && (
          <progress value={file.progress.percent} max={100} />
        )}
      </div>
      {file?.status === "failed" && (
        <button
          type="button"
          onClick={() => {
            uploader.retry(file.id);
          }}
        >
          Retry
        </button>
      )}
      {file?.status === "complete" && (
        <p id="saved-avatar">
          Saved as {file.result.key}{" "}
          <img src={file.result.url} alt="Your avatar" />
        </p>
      )}
      {file?.status === "failed" && <p role="alert">{file.error.message}</p>}
      {uploader.rejections.map((rejection) => (
        <p key={rejection.id} role="alert">
          {rejection.message}
        </p>
      ))}
    </>
  );
};
