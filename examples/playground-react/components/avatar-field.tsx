"use client";

import { useDropzone, useUploader } from "@puppy/react";
import type { RouteConfig } from "puppy/server";

import { upload } from "../lib/upload";
import type { UploadRouter } from "../server/uploads";

export const AvatarField = ({
  config,
}: {
  readonly config: RouteConfig<UploadRouter>["avatar"];
}) => {
  const avatar = useUploader(upload.avatar, { autoUpload: true, config });
  const dz = useDropzone(avatar, { paste: true, required: true });
  const [file] = avatar.files;
  const uploaded = file?.status === "complete" ? file.url : null;
  const preview = file?.preview ?? uploaded;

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
            avatar.retry(file.id);
          }}
        >
          Retry
        </button>
      )}
      {avatar.rejections.map((rejection) => (
        <p key={rejection.id} role="alert">
          {rejection.message}
        </p>
      ))}
      {avatar.refs.map((ref) => (
        <input key={ref} type="hidden" name="avatar" value={ref} />
      ))}
      <button type="submit" disabled={avatar.status === "busy"}>
        Save
      </button>
    </>
  );
};
