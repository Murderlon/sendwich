"use client";

import { useDropzone, useUploader } from "@puppy/react";

import { saveAttachments } from "../app/actions";
import { upload } from "../lib/upload";

const formatEta = (eta: number | null) =>
  eta === null ? "" : `${Math.ceil(eta)} s left`;

export const TicketAttachments = ({
  ticketId,
}: {
  readonly ticketId: string;
}) => {
  const uploader = useUploader(upload.attachments, { input: { ticketId } });
  const dz = useDropzone(uploader);

  return (
    <form
      // @effect-diagnostics-next-line asyncFunction:off -- app code from research/03-api/05-react.md awaits the upload in a form action
      action={async () => {
        const { completed, failed, error } = await uploader.upload();

        if (error || failed.length > 0 || completed.length === 0) {
          return;
        }

        await saveAttachments(
          ticketId,
          completed.map((file) => file.ref)
        );
        uploader.reset();
      }}
    >
      <div {...dz.rootProps}>
        <input {...dz.inputProps} /> Drop files or press Enter to browse
      </div>
      <ul>
        {uploader.files.map((file) => (
          <li key={file.id} data-state={file.status}>
            {file.name}{" "}
            <input
              aria-label={`Caption for ${file.name}`}
              value={file.meta.caption ?? ""}
              onChange={(event) => {
                uploader.setMeta(file.id, { caption: event.target.value });
              }}
            />{" "}
            {file.status === "uploading" && `${file.progress.percent}%`}
            {file.status === "failed" && (
              <>
                <span role="alert">{file.error.message}</span>{" "}
                <button
                  type="button"
                  onClick={() => {
                    uploader.retry(file.id);
                  }}
                >
                  Retry
                </button>
              </>
            )}{" "}
            <button
              type="button"
              onClick={() => {
                uploader.remove(file.id);
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {uploader.error && <p role="alert">{uploader.error.message}</p>}
      <button
        type="submit"
        disabled={uploader.status === "busy" || uploader.files.length === 0}
      >
        Upload and save
      </button>
      <p>
        {uploader.progress.percent}% · {formatEta(uploader.progress.eta)}
      </p>
    </form>
  );
};
