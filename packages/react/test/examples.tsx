import * as Schema from "effect/Schema";
import { httpUpload } from "puppy/client";

import { useDropzone, useUploader } from "../src/index.js";

const Uploaded = Schema.Struct({ id: Schema.String });

// @effect-diagnostics-next-line asyncFunction:off -- app code awaits the response body before it decodes it
const uploadedOf = async (response: Response) =>
  await Schema.decodeUnknownPromise(Uploaded)(await response.json());

export const avatar = httpUpload({
  accept: ["image/png"],
  maxFiles: 1,
  maxSize: "1MB",
  result: uploadedOf,
  url: "/api/upload/avatar",
});

export const attachments = httpUpload<
  typeof Uploaded.Type,
  { readonly caption?: string },
  { readonly ticketId: string }
>({
  accept: ["application/pdf", "image/*"],
  fields: ({ input, meta }) => ({
    caption: meta.caption ?? "",
    ticketId: input.ticketId,
  }),
  maxFiles: 10,
  maxSize: "1MB",
  result: uploadedOf,
  url: "/api/upload/attachments",
});

export const AvatarField = () => {
  const uploader = useUploader(avatar, { autoUpload: true });
  const dz = useDropzone(uploader, { paste: true, required: true });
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
      {uploader.rejections.map((rejection) => (
        <p key={rejection.id} role="alert">
          {rejection.message}
        </p>
      ))}
      {file?.status === "complete" && (
        <input type="hidden" name="avatar" value={file.result.id} />
      )}
      <button type="submit" disabled={uploader.status === "busy"}>
        Save
      </button>
    </>
  );
};

export const ProfileForm = ({
  saveProfile,
}: {
  readonly saveProfile: (form: FormData) => void;
}) => (
  <form action={saveProfile}>
    <AvatarField />
  </form>
);

export const TicketAttachments = ({
  ticketId,
  saveAttachments,
}: {
  readonly ticketId: string;
  readonly saveAttachments: (
    ticketId: string,
    ids: readonly string[]
  ) => Promise<void>;
}) => {
  const uploader = useUploader(attachments, { input: { ticketId } });
  const dz = useDropzone(uploader);

  return (
    <form
      // @effect-diagnostics-next-line asyncFunction:off -- app code awaits the upload in a form action
      action={async () => {
        const { completed, failed, error } = await uploader.upload();

        if (error || failed.length > 0 || completed.length === 0) {
          return;
        }

        await saveAttachments(
          ticketId,
          completed.map((file) => file.result.id)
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
            {file.name}
            <input
              aria-label={`Caption for ${file.name}`}
              value={file.meta.caption ?? ""}
              onChange={(event) => {
                uploader.setMeta(file.id, { caption: event.target.value });
              }}
            />
            {file.status === "uploading" && `${file.progress.percent}%`}
            {file.status === "failed" && (
              <>
                <span role="alert">{file.error.message}</span>
                <button
                  type="button"
                  onClick={() => {
                    uploader.retry(file.id);
                  }}
                >
                  Retry
                </button>
              </>
            )}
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
      <p>{uploader.progress.percent}%</p>
    </form>
  );
};
