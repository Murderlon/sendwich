import { createClient } from "puppy/client";
import type { RouterConfig } from "puppy/server";

import { useDropzone, useUploader } from "../src/index.js";
import type { UploadRouter } from "./router.js";

const upload = createClient<UploadRouter>();

type AvatarConfig = RouterConfig<UploadRouter>["avatar"];

export const AvatarField = ({ config }: { readonly config: AvatarConfig }) => {
  const avatar = useUploader(upload.avatar, { autoUpload: true, config });
  const dz = useDropzone(avatar, { paste: true, required: true });
  const [file] = avatar.files;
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

export const ProfileForm = ({
  config,
  saveProfile,
}: {
  readonly config: AvatarConfig;
  readonly saveProfile: (form: FormData) => void;
}) => (
  <form action={saveProfile}>
    <AvatarField config={config} />
  </form>
);

export const TicketAttachments = ({
  ticketId,
  saveAttachments,
}: {
  readonly ticketId: string;
  readonly saveAttachments: (
    ticketId: string,
    refs: readonly string[]
  ) => Promise<void>;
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
