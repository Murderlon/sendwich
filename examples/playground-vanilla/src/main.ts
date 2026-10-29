import { httpUpload } from "puppy/client";
import type { UploadFile, Uploader, UploadProof } from "puppy/client";
import { dropzone, fileInput, openPicker } from "puppy/dom";
import { resizeImage } from "puppy/image";

type NoMeta = Readonly<Record<string, never>>;

type PlaygroundUploader<Result, Proof extends UploadProof> = Uploader<
  Result,
  NoMeta,
  Proof
>;

type Listed<Result, Proof extends UploadProof> = UploadFile<
  Result,
  NoMeta,
  Proof
>;

const byId = <E extends HTMLElement>(
  id: string,
  kind: abstract new () => E
): E => {
  const found = document.querySelector(`#${id}`);

  if (!(found instanceof kind)) {
    throw new TypeError(`The playground markup has no #${id}`);
  }

  return found;
};

const tag = (name: string, text: string) => {
  const created = document.createElement(name);

  created.textContent = text;

  return created;
};

const button = (text: string, onClick: () => void) => {
  const created = document.createElement("button");

  created.type = "button";
  created.textContent = text;
  created.addEventListener("click", onClick);

  return created;
};

const statusOf = <Result, Proof extends UploadProof>(
  file: Listed<Result, Proof>
) => {
  if (file.status === "uploading") {
    return `uploading ${file.progress.percent}%`;
  }

  if (file.status === "complete") {
    return `complete ${JSON.stringify(file.result)}`;
  }

  return file.status === "failed"
    ? `failed: ${file.error.message}`
    : file.status;
};

const previewOf = (url: string) => {
  const image = document.createElement("img");

  image.alt = "";
  image.className = "preview";
  image.src = url;

  return image;
};

const itemOf = <Result, Proof extends UploadProof>(
  uploader: PlaygroundUploader<Result, Proof>,
  file: Listed<Result, Proof>
) => {
  const item = document.createElement("li");

  item.dataset.state = file.status;
  item.append(
    ...(file.preview === null ? [] : [previewOf(file.preview)]),
    tag("strong", file.name),
    " ",
    tag("code", file.relativePath ?? ""),
    " ",
    tag("span", statusOf(file)),
    " ",
    tag("small", `${file.type}, ${file.size} bytes`)
  );

  if (file.status === "failed") {
    item.append(
      " ",
      button("Retry", () => {
        uploader.retry(file.id);
      })
    );
  }

  item.append(
    " ",
    button("Remove", () => {
      uploader.remove(file.id);
    })
  );

  return item;
};

const render = <Result, Proof extends UploadProof>(
  uploader: PlaygroundUploader<Result, Proof>,
  name: string
) => {
  const list = byId(`${name}-files`, HTMLElement);
  const alerts = byId(`${name}-rejections`, HTMLElement);

  uploader.subscribe(({ error, files, rejections }) => {
    list.replaceChildren(...files.map((file) => itemOf(uploader, file)));
    alerts.replaceChildren(
      ...[...rejections.map(({ message }) => message), error?.message ?? []]
        .flat()
        .map((message) => {
          const alert = tag("p", message);

          alert.setAttribute("role", "alert");

          return alert;
        })
    );
  });
};

const plain = (accept: readonly string[], maxFiles: number) =>
  httpUpload({
    accept,
    fields: ({ file }) => ({ label: file.name }),
    maxFiles,
    maxSize: "25MB",
    url: "/api/plain",
  });

const attachments = plain(["application/pdf", "image/*"], 10).uploader({
  autoUpload: true,
});

const avatar = plain(["image/png"], 1).uploader({ autoUpload: true });

const profile = plain(["image/webp"], 1).uploader({
  autoUpload: true,
  preview: true,
  sourceAccept: ["image/*"],
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

const gallery = plain(["image/*"], 50).uploader({
  autoUpload: true,
  preview: { size: 320 },
});

render(attachments, "attachments");

render(avatar, "avatar");

render(profile, "profile");

render(gallery, "gallery");

const browsing = new AbortController();

const browse = { signal: browsing.signal };

const cleanups = [
  dropzone(byId("attachments-drop", HTMLElement), attachments, {
    paste: true,
  }),
  fileInput(byId("attachments-input", HTMLInputElement), attachments, {
    required: true,
  }),
  dropzone(byId("avatar-drop", HTMLElement), avatar, { noClick: true }),
  dropzone(byId("profile-drop", HTMLElement), profile),
  dropzone(byId("gallery-drop", HTMLElement), gallery),
  () => {
    browsing.abort();
  },
];

byId("avatar-browse", HTMLElement).addEventListener(
  "click",
  () => {
    openPicker(avatar, browse);
  },
  browse
);

byId("detach", HTMLElement).addEventListener("click", () => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

byId("attachments-form", HTMLElement).addEventListener("submit", (event) => {
  event.preventDefault();
  byId("attachments-saved", HTMLElement).textContent =
    `Saved ${attachments.getSnapshot().files.filter(({ status }) => status === "complete").length} files`;
});
