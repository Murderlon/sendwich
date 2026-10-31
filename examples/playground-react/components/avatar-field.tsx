"use client";

import { useDropzone, useUploader } from "@puppy/react";
import { resizeImage } from "puppy/image";
import { useEffect, useRef, useState } from "react";

import type { SavedAvatar } from "../lib/upload";
import { avatar, saveAvatar } from "../lib/upload";

export const AvatarField = () => {
  const uploader = useUploader(avatar, {
    autoUpload: true,
    preview: true,
    transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
  });

  const dz = useDropzone(uploader, { paste: true });
  const [file] = uploader.files;
  const preview = file?.preview ?? null;
  const completed = file?.status === "complete" ? file : null;
  const sent = useRef(new Set<string>());

  const [saved, setSaved] = useState<{
    readonly id: string;
    readonly answer: SavedAvatar;
  } | null>(null);

  useEffect(() => {
    if (completed === null || sent.current.has(completed.id)) {
      return;
    }

    sent.current.add(completed.id);

    const save = async () => {
      setSaved({
        answer: await saveAvatar(completed.result.token),
        id: completed.id,
      });
    };

    void save();
  }, [completed]);

  const answer = saved !== null && saved.id === file?.id ? saved.answer : null;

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
      {answer?.url !== undefined && (
        <p id="saved-avatar">
          Saved as {answer.key} <img src={answer.url} alt="Your avatar" />
        </p>
      )}
      {answer?.message !== undefined && <p role="alert">{answer.message}</p>}
      {file?.status === "failed" && <p role="alert">{file.error.message}</p>}
      {uploader.error !== null && <p role="alert">{uploader.error.message}</p>}
      {uploader.rejections.map((rejection) => (
        <p key={rejection.id} role="alert">
          {rejection.message}
        </p>
      ))}
    </>
  );
};
