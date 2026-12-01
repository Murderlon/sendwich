"use client";

import type { UploadFile } from "sendwich/client";
import { resizeImage } from "sendwich/image";
import { useDropzone, useUploader } from "sendwich/react";

import { avatar } from "../lib/upload";
import type { SavedAvatar } from "../lib/upload";

const statusOf = <Result, Meta>(file: UploadFile<Result, Meta> | undefined) => {
  if (file === undefined || file.status === "canceled") {
    return "Click or drop a PNG, JPG or WebP image";
  }

  if (file.status === "complete") {
    return "Saved";
  }

  return file.status === "uploading"
    ? `Uploading… ${file.progress.percent}%`
    : "Uploading…";
};

export const ProfilePhoto = ({
  saved,
}: {
  readonly saved: SavedAvatar | null;
}) => {
  const uploader = useUploader(avatar, {
    autoUpload: true,
    files: saved === null ? [] : [saved],
    preview: true,
    source: { maxSize: "20MB" },
    transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
  });

  const dz = useDropzone(uploader, { paste: true });
  const [file] = uploader.files;
  const complete = file?.status === "complete";
  const photo = complete ? file.result.url : (file?.preview ?? null);

  return (
    <section className="card flex items-center gap-5">
      <div
        {...dz.rootProps}
        id="avatar-drop"
        aria-label="Change profile photo"
        className="size-20 shrink-0 cursor-pointer overflow-hidden rounded-full bg-gray-100 ring-1 ring-gray-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 data-[state=dragging]:ring-4 data-[state=dragging]:ring-blue-300"
      >
        <input {...dz.inputProps} />
        {photo === null ? (
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-full p-4">
            <path
              className="fill-gray-400"
              d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5Z"
            />
          </svg>
        ) : (
          <img
            id={complete ? "saved-avatar" : undefined}
            src={photo}
            alt={complete ? "Your profile photo" : ""}
            className={`size-full object-cover ${complete ? "" : "opacity-60"}`}
          />
        )}
      </div>

      <div className="min-w-0 space-y-1">
        <h2 className="font-semibold">Profile photo</h2>
        {file?.status === "failed" ? (
          <p className="flex gap-3 text-sm">
            <span role="alert" className="text-red-600">
              {file.error.message}
            </span>
            <button
              type="button"
              className="text-button"
              onClick={() => {
                uploader.retry(file.id);
              }}
            >
              Retry
            </button>
          </p>
        ) : (
          <p className="text-sm text-gray-500">{statusOf(file)}</p>
        )}
        {uploader.rejections.map((rejection) => (
          <p key={rejection.id} role="alert" className="text-sm text-red-600">
            {rejection.message}
          </p>
        ))}
      </div>
    </section>
  );
};
