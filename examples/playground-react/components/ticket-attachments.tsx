"use client";

import { useDropzone, useUploader } from "@puppy/react";

import { attachments } from "../lib/upload";

const formatEta = (eta: number | null) =>
  eta === null ? "" : `${Math.ceil(eta)} s left`;

export const TicketAttachments = ({
  ticketId,
}: {
  readonly ticketId: string;
}) => {
  const uploader = useUploader(attachments, { input: { ticketId } });
  const dz = useDropzone(uploader);

  return (
    <form
      // @effect-diagnostics-next-line asyncFunction:off -- app code awaits the upload in a form action
      action={async () => {
        await uploader.upload();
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
            {file.status === "complete" && JSON.stringify(file.result)}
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
        Upload
      </button>
      <p>
        {uploader.progress.percent}% · {formatEta(uploader.progress.eta)}
      </p>
    </form>
  );
};
