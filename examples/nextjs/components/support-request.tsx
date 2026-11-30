"use client";

import { useState, useTransition } from "react";
import type { SubmitEvent } from "react";
import { useDropzone, useUploader } from "sendwich/react";

import { sendRequest } from "../app/actions";
import type { SentRequest } from "../lib/support";
import { attachments } from "../lib/upload";

const sizeOf = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  return bytes < 1_000_000
    ? `${(bytes / 1000).toFixed(1)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
};

const extensionOf = (name: string) =>
  name.includes(".") ? (name.split(".").at(-1)?.toUpperCase() ?? "") : "FILE";

export const SupportRequest = () => {
  const uploader = useUploader(attachments, { preview: true });
  const dz = useDropzone(uploader, { noClick: true, paste: true });
  const [sending, startSending] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<SentRequest | null>(null);

  const send = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;

    setProblem(null);
    startSending(async () => {
      const { canceled, completed, failed } = await uploader.upload();

      if (failed.length > 0 || canceled.length > 0) {
        setProblem("Some attachments did not upload. Retry or remove them.");

        return;
      }

      const body = new FormData(form);

      for (const file of completed) {
        body.append("attachment", file.result.id);
      }

      const reply = await sendRequest(body);

      if ("message" in reply) {
        setProblem(reply.message);

        return;
      }

      form.reset();

      for (const file of completed) {
        uploader.remove(file.id);
      }

      uploader.dismissRejection();

      setSent(reply.sent);
    });
  };

  return (
    <section className="card space-y-5">
      <h2 className="font-semibold">New support request</h2>

      {sent !== null && (
        <div
          id="request-sent"
          role="status"
          className="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800"
        >
          <p className="font-semibold">
            Request #{sent.number} sent with {sent.attachments.length}{" "}
            {sent.attachments.length === 1 ? "attachment" : "attachments"}
          </p>
          <ul className="mt-2 space-y-1">
            {sent.attachments.map(({ caption, id, name }) => (
              <li key={id}>
                {name}
                {caption !== "" && (
                  <span className="text-green-700"> · {caption}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form onSubmit={send} className="space-y-5">
        <label className="label">
          Subject
          <input name="subject" required className="field" />
        </label>

        <label className="label">
          Message
          <textarea name="message" rows={4} className="field" />
        </label>

        <div>
          <p className="label">Attachments</p>
          <div
            {...dz.rootProps}
            id="attachments-drop"
            className="mt-1 rounded-lg border-2 border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-600 data-[state=dragging]:border-blue-500 data-[state=dragging]:bg-blue-50"
          >
            <input {...dz.inputProps} />
            Drop files here, paste, or{" "}
            <button type="button" className="text-button" onClick={dz.open}>
              browse
            </button>
            <p className="mt-1 text-xs text-gray-500">
              PDF or images, up to 10 files of 25 MB each
            </p>
          </div>
          {uploader.rejections.map((rejection) => (
            <p
              key={rejection.id}
              role="alert"
              className="mt-2 text-sm text-red-600"
            >
              {rejection.message}
            </p>
          ))}
        </div>

        <ul id="attachments-files" className="space-y-3">
          {uploader.files.map((file) => (
            <li
              key={file.id}
              data-state={file.status}
              className="flex gap-3 rounded-lg border border-gray-200 p-3 data-[state=failed]:border-red-300 data-[state=failed]:bg-red-50"
            >
              {file.preview === null ? (
                <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-gray-100 text-xs font-semibold text-gray-500">
                  {extensionOf(file.name)}
                </span>
              ) : (
                <img
                  src={file.preview}
                  alt=""
                  className="size-12 shrink-0 rounded-md object-cover"
                />
              )}

              <div className="min-w-0 flex-1 space-y-2">
                <p className="flex justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{file.name}</span>
                  <span className="shrink-0 text-gray-500">
                    {sizeOf(file.size)}
                  </span>
                </p>

                <label className="block text-xs text-gray-600">
                  Caption (optional)
                  <input
                    value={file.meta.caption ?? ""}
                    placeholder="What does this file show?"
                    disabled={
                      file.status !== "idle" &&
                      file.status !== "failed" &&
                      file.status !== "canceled"
                    }
                    className="field"
                    onChange={(event) => {
                      uploader.setMeta(file.id, {
                        caption: event.target.value,
                      });
                    }}
                  />
                </label>

                {file.status === "uploading" && (
                  <div
                    role="progressbar"
                    aria-label={`Uploading ${file.name}`}
                    aria-valuenow={file.progress.percent}
                    className="h-1.5 overflow-hidden rounded-full bg-gray-100"
                  >
                    <div
                      className="h-full bg-blue-600 transition-[width]"
                      style={{ width: `${file.progress.percent}%` }}
                    />
                  </div>
                )}

                {file.status === "failed" && (
                  <p role="alert" className="text-sm text-red-600">
                    {file.error.message}
                  </p>
                )}

                <p className="flex gap-4">
                  {(file.status === "failed" || file.status === "canceled") && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        uploader.retry(file.id);
                      }}
                    >
                      Retry
                    </button>
                  )}
                  {(file.status === "queued" ||
                    file.status === "uploading") && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        uploader.cancel(file.id);
                      }}
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      uploader.remove(file.id);
                    }}
                  >
                    Remove
                  </button>
                </p>
              </div>
            </li>
          ))}
        </ul>

        {problem !== null && (
          <p id="request-problem" role="alert" className="text-sm text-red-600">
            {problem}
          </p>
        )}

        <button type="submit" disabled={sending} className="button">
          {sending ? "Sending…" : "Send request"}
        </button>
      </form>
    </section>
  );
};
