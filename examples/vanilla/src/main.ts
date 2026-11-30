import type { UploadFile } from "sendwich/client";
import { dropzone, openPicker } from "sendwich/dom";
import { resizeImage } from "sendwich/image";

import type { Session } from "../server/avatar-uploads.ts";
import type { RequestReply, SentRequest } from "../server/support.ts";
import { attachments, avatar } from "./upload.ts";
import type { SavedAvatar } from "./upload.ts";

type Attachment = UploadFile<
  { readonly id: string; readonly name: string; readonly size: number },
  { readonly caption?: string }
>;

const byId = <Found extends Element>(
  id: string,
  kind: abstract new () => Found
): Found => {
  const found = document.querySelector(`#${id}`);

  if (!(found instanceof kind)) {
    throw new TypeError(`index.html has no #${id}`);
  }

  return found;
};

const element = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  ...children: (Node | string)[]
) => {
  const created = document.createElement(tag);

  created.className = className;
  created.append(...children);

  return created;
};

const button = (text: string, onClick: () => void) => {
  const created = element("button", "text-button", text);

  created.type = "button";
  created.addEventListener("click", onClick);

  return created;
};

const alert = (text: string) => {
  const created = element("p", "text-sm text-red-600", text);

  created.setAttribute("role", "alert");

  return created;
};

const sizeOf = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  return bytes < 1_000_000
    ? `${(bytes / 1000).toFixed(1)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
};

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

const extensionOf = (name: string) =>
  name.includes(".") ? (name.split(".").at(-1)?.toUpperCase() ?? "") : "FILE";

const bodyOf = async <Body>(
  response: Response,
  is: (body: unknown) => body is Body
) => {
  const body: unknown = await response.json();

  if (!is(body)) {
    throw new TypeError(`${response.url} answered an unexpected body`);
  }

  return body;
};

const account = await bodyOf(
  await fetch("/api/account"),
  (
    body
  ): body is {
    readonly avatar: SavedAvatar | null;
    readonly user: Session["user"];
  } => body instanceof Object && "avatar" in body && "user" in body
);

byId("account-user", HTMLElement).textContent =
  account.user === null ? "Signed out" : `Signed in as ${account.user.id}`;

const profile = avatar.uploader({
  autoUpload: true,
  files: account.avatar === null ? [] : [account.avatar],
  preview: true,
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

dropzone(byId("avatar-drop", HTMLElement), profile, { paste: true });

const placeholder = byId("avatar-placeholder", SVGElement);

const photo = byId("avatar-photo", HTMLImageElement);

const avatarStatus = byId("avatar-status", HTMLElement);

const renderProfile = ({
  files: [file],
  rejections,
}: ReturnType<typeof profile.getSnapshot>) => {
  const complete = file?.status === "complete";
  const shown = complete ? file.result.url : (file?.preview ?? null);

  placeholder.toggleAttribute("hidden", shown !== null);
  photo.hidden = shown === null;
  photo.id = complete ? "saved-avatar" : "avatar-photo";
  photo.alt = complete ? "Your profile photo" : "";
  photo.classList.toggle("opacity-60", !complete);

  if (shown !== null) {
    photo.src = shown;
  }

  const line = element("p", "text-sm text-gray-500", statusOf(file));

  if (file?.status === "failed") {
    const failure = element("span", "text-red-600", file.error.message);

    failure.setAttribute("role", "alert");
    line.className = "flex gap-3 text-sm";
    line.replaceChildren(
      failure,
      button("Retry", () => {
        profile.retry(file.id);
      })
    );
  }

  avatarStatus.replaceChildren(
    line,
    ...rejections.map(({ message }) => alert(message))
  );
};

renderProfile(profile.getSnapshot());

profile.subscribe(renderProfile);

const uploads = attachments.uploader({ preview: true });

dropzone(byId("attachments-drop", HTMLElement), uploads, {
  noClick: true,
  paste: true,
});

byId("attachments-browse", HTMLElement).addEventListener("click", () => {
  openPicker(uploads);
});

const show = (parent: Element, children: readonly Element[]) => {
  if (
    parent.children.length !== children.length ||
    children.some((child, index) => parent.children[index] !== child)
  ) {
    parent.replaceChildren(...children);
  }
};

const rows = new Map<
  string,
  { readonly item: HTMLLIElement; readonly update: (file: Attachment) => void }
>();

const rowOf = (file: Attachment) => {
  const thumbnail = element(
    "span",
    "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-gray-100 text-xs font-semibold text-gray-500",
    extensionOf(file.name)
  );

  const caption = element("input", "field");

  caption.placeholder = "What does this file show?";
  caption.value = file.meta.caption ?? "";
  caption.addEventListener("input", () => {
    uploads.setMeta(file.id, { caption: caption.value });
  });

  const bar = element("div", "h-full bg-blue-600 transition-[width]");

  const progress = element(
    "div",
    "h-1.5 overflow-hidden rounded-full bg-gray-100",
    bar
  );

  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", `Uploading ${file.name}`);

  const error = alert("");

  const retry = button("Retry", () => {
    uploads.retry(file.id);
  });

  const cancel = button("Cancel", () => {
    uploads.cancel(file.id);
  });

  const remove = button("Remove", () => {
    uploads.remove(file.id);
  });

  const heading = element(
    "p",
    "flex justify-between gap-3 text-sm",
    element("span", "truncate font-medium", file.name),
    element("span", "shrink-0 text-gray-500", sizeOf(file.size))
  );

  const label = element(
    "label",
    "block text-xs text-gray-600",
    "Caption (optional)",
    caption
  );

  const actions = element("p", "flex gap-4");
  const details = element("div", "min-w-0 flex-1 space-y-2");

  const item = element(
    "li",
    "flex gap-3 rounded-lg border border-gray-200 p-3 data-[state=failed]:border-red-300 data-[state=failed]:bg-red-50",
    thumbnail,
    details
  );

  const update = (next: Attachment) => {
    item.dataset.state = next.status;

    if (next.preview !== null && thumbnail.firstElementChild === null) {
      const image = element("img", "size-full object-cover");

      image.alt = "";
      image.src = next.preview;
      thumbnail.replaceChildren(image);
    }

    caption.disabled = !["idle", "failed", "canceled"].includes(next.status);

    if (next.status === "uploading") {
      bar.style.width = `${next.progress.percent}%`;
      progress.setAttribute("aria-valuenow", String(next.progress.percent));
    }

    if (next.status === "failed") {
      error.textContent = next.error.message;
    }

    show(details, [
      heading,
      label,
      ...(next.status === "uploading" ? [progress] : []),
      ...(next.status === "failed" ? [error] : []),
      actions,
    ]);
    show(actions, [
      ...(next.status === "failed" || next.status === "canceled"
        ? [retry]
        : []),
      ...(next.status === "queued" || next.status === "uploading"
        ? [cancel]
        : []),
      remove,
    ]);
  };

  return { item, update };
};

const renderAttachments = ({
  files,
  rejections,
}: ReturnType<typeof uploads.getSnapshot>) => {
  for (const id of rows.keys()) {
    if (!files.some((file) => file.id === id)) {
      rows.delete(id);
    }
  }

  show(
    byId("attachments-files", HTMLElement),
    files.map((file) => {
      const row = rows.get(file.id) ?? rowOf(file);

      rows.set(file.id, row);
      row.update(file);

      return row.item;
    })
  );
  show(
    byId("attachments-rejections", HTMLElement),
    rejections.map(({ message }) => alert(message))
  );
};

uploads.subscribe(renderAttachments);

const form = byId("request-form", HTMLFormElement);

const send = byId("request-send", HTMLButtonElement);

const problem = alert("");

problem.id = "request-problem";

const showProblem = (text: string) => {
  problem.textContent = text;

  if (text === "") {
    problem.remove();
  } else {
    send.before(problem);
  }
};

const showSent = (sent: SentRequest) => {
  const confirmation = element(
    "div",
    "rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800",
    element(
      "p",
      "font-semibold",
      `Request #${sent.number} sent with ${sent.attachments.length} ${sent.attachments.length === 1 ? "attachment" : "attachments"}`
    ),
    element(
      "ul",
      "mt-2 space-y-1",
      ...sent.attachments.map(({ caption, name }) =>
        element(
          "li",
          "",
          name,
          ...(caption === ""
            ? []
            : [element("span", "text-green-700", ` · ${caption}`)])
        )
      )
    )
  );

  confirmation.id = "request-sent";
  confirmation.setAttribute("role", "status");
  byId("request-outcome", HTMLElement).replaceChildren(confirmation);
};

const sendRequest = async () => {
  const { canceled, completed, failed } = await uploads.upload();

  if (failed.length > 0 || canceled.length > 0) {
    showProblem("Some attachments did not upload. Retry or remove them.");

    return;
  }

  const body = new FormData(form);

  for (const file of completed) {
    body.append("attachment", file.result.id);
  }

  const reply = await bodyOf(
    await fetch("/api/requests", { body, method: "POST" }),
    (answer): answer is RequestReply =>
      answer instanceof Object && ("message" in answer || "sent" in answer)
  );

  if ("message" in reply) {
    showProblem(reply.message);

    return;
  }

  form.reset();
  uploads.reset();
  showSent(reply.sent);
};

const submit = async () => {
  showProblem("");
  send.disabled = true;
  send.textContent = "Sending…";

  try {
    await sendRequest();
  } finally {
    send.disabled = false;
    send.textContent = "Send request";
  }
};

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void submit();
});
