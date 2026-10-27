import { createClient } from "puppy/client";
import { dropzone, fileInput, openPicker, paste } from "puppy/dom";
import { resizeImage } from "puppy/image";
import type { RouteContract } from "puppy/server";

interface HarnessRoute extends RouteContract {
  readonly inputIn: undefined;
  readonly metaIn: undefined;
  readonly result: { readonly route: string; readonly savedKey: string };
}

interface HarnessRouter {
  readonly $types?: {
    readonly routes: {
      readonly attachments: HarnessRoute;
      readonly avatar: HarnessRoute;
      readonly gallery: HarnessRoute;
      readonly profile: HarnessRoute;
    };
    readonly errorData: unknown;
  };
}

const upload = createClient<HarnessRouter>();

type PlaygroundUploader = ReturnType<typeof upload.attachments.uploader>;

type Listed = ReturnType<PlaygroundUploader["getSnapshot"]>["files"][number];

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

const statusOf = (file: Listed) => {
  if (file.status === "uploading") {
    return `uploading ${file.progress.percent}%`;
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

const itemOf = (uploader: PlaygroundUploader, file: Listed) => {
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

const render = (uploader: PlaygroundUploader, name: string) => {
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

const attachments = upload.attachments.uploader({ autoUpload: true });

const avatar = upload.avatar.uploader({ autoUpload: true });

const profile = upload.profile.uploader({
  autoUpload: true,
  preview: true,
  sourceAccept: ["image/*"],
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

const gallery = upload.gallery.uploader({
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
  dropzone(byId("attachments-drop", HTMLElement), attachments),
  fileInput(byId("attachments-input", HTMLInputElement), attachments, {
    required: true,
  }),
  paste(document, attachments),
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
    `Saved ${attachments.getSnapshot().refs.length} refs`;
});
