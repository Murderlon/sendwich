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

const find = <Found extends Element>(
  root: ParentNode,
  selector: string,
  kind: abstract new () => Found
): Found => {
  const found = root.querySelector(selector);

  if (!(found instanceof kind)) {
    throw new TypeError(`index.html has no ${selector}`);
  }

  return found;
};

const alertOf = (message: string) => {
  const alert = document.createElement("p");

  alert.className = "text-sm text-red-600";
  alert.setAttribute("role", "alert");
  alert.textContent = message;

  return alert;
};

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

find(document, "#account-user", HTMLElement).textContent =
  account.user === null ? "Signed out" : `Signed in as ${account.user.id}`;

const profile = avatar.uploader({
  autoUpload: true,
  files: account.avatar === null ? [] : [account.avatar],
  preview: true,
  source: { maxSize: "20MB" },
  transform: resizeImage({ format: "webp", maxHeight: 512, maxWidth: 512 }),
});

dropzone(find(document, "#avatar-drop", HTMLElement), profile, {
  paste: true,
});

const placeholder = find(document, "#avatar-placeholder", SVGElement);

const photo = find(document, "#avatar-photo", HTMLImageElement);

const hint = find(document, "#avatar-hint", HTMLElement);

const failure = find(document, "#avatar-failure", HTMLElement);

const failureMessage = find(failure, "[role=alert]", HTMLElement);

const avatarRejections = find(document, "#avatar-rejections", HTMLElement);

find(failure, "button", HTMLButtonElement).addEventListener("click", () => {
  profile.retry();
});

const hintOf = (file: UploadFile<unknown, unknown> | undefined) => {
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

  hint.hidden = file?.status === "failed";
  hint.textContent = hintOf(file);
  failure.hidden = file?.status !== "failed";
  failureMessage.textContent =
    file?.status === "failed" ? file.error.message : "";
  avatarRejections.replaceChildren(
    ...rejections.map(({ message }) => alertOf(message))
  );
};

renderProfile(profile.getSnapshot());

profile.subscribe(renderProfile);

const uploads = attachments.uploader({ preview: true });

const list = find(document, "#attachments-files", HTMLUListElement);

const rowTemplate = find(document, "#attachment-row", HTMLTemplateElement);

const attachmentRejections = find(
  document,
  "#attachments-rejections",
  HTMLElement
);

dropzone(find(document, "#attachments-drop", HTMLElement), uploads, {
  noClick: true,
  paste: true,
});

find(document, "#attachments-browse", HTMLElement).addEventListener(
  "click",
  () => {
    openPicker(uploads);
  }
);

list.addEventListener("click", ({ target }) => {
  const button =
    target instanceof Element
      ? target.closest<HTMLElement>("[data-action]")
      : null;

  const id = button?.closest("li")?.dataset.id;

  if (id === undefined) {
    return;
  }

  const action = button?.dataset.action;

  if (action === "retry") {
    uploads.retry(id);
  } else if (action === "cancel") {
    uploads.cancel(id);
  } else {
    uploads.remove(id);
  }
});

list.addEventListener("input", ({ target }) => {
  const id =
    target instanceof HTMLInputElement
      ? target.closest("li")?.dataset.id
      : undefined;

  if (target instanceof HTMLInputElement && id !== undefined) {
    uploads.setMeta(id, { caption: target.value });
  }
});

const rows = new Map<string, HTMLLIElement>();

const rowOf = (file: Attachment) => {
  const row =
    rows.get(file.id) ??
    find(document.importNode(rowTemplate.content, true), "li", HTMLLIElement);

  if (!rows.has(file.id)) {
    row.dataset.id = file.id;
    find(row, "[data-name]", HTMLElement).textContent = file.name;
    find(row, "[data-size]", HTMLElement).textContent = sizeOf(file.size);
    find(row, "[data-thumbnail]", HTMLElement).textContent = extensionOf(
      file.name
    );
    find(row, "[data-caption]", HTMLInputElement).value =
      file.meta.caption ?? "";
    find(row, "[data-progress]", HTMLElement).ariaLabel =
      `Uploading ${file.name}`;
    rows.set(file.id, row);
  }

  return row;
};

const update = (row: HTMLLIElement, file: Attachment) => {
  const thumbnail = find(row, "[data-thumbnail]", HTMLElement);
  const progress = find(row, "[data-progress]", HTMLElement);
  const error = find(row, "[data-error]", HTMLElement);

  row.dataset.state = file.status;

  if (file.preview !== null && thumbnail.firstElementChild === null) {
    const image = document.createElement("img");

    image.alt = "";
    image.className = "size-full object-cover";
    image.src = file.preview;
    thumbnail.replaceChildren(image);
  }

  find(row, "[data-caption]", HTMLInputElement).disabled =
    !file.editable || file.status === "complete";
  progress.hidden = file.status !== "uploading";

  if (file.status === "uploading") {
    find(progress, "div", HTMLElement).style.width =
      `${file.progress.percent}%`;
    progress.ariaValueNow = String(file.progress.percent);
  }

  error.hidden = file.status !== "failed";
  error.textContent = file.status === "failed" ? file.error.message : "";
  find(row, "[data-action=retry]", HTMLElement).hidden =
    file.status !== "failed" && file.status !== "canceled";
  find(row, "[data-action=cancel]", HTMLElement).hidden =
    file.status !== "queued" && file.status !== "uploading";
};

uploads.subscribe(({ files, rejections }) => {
  for (const id of rows.keys()) {
    if (!files.some((file) => file.id === id)) {
      rows.delete(id);
    }
  }

  const items = files.map((file) => {
    const row = rowOf(file);

    update(row, file);

    return row;
  });

  if (
    list.children.length !== items.length ||
    items.some((item, index) => list.children[index] !== item)
  ) {
    list.replaceChildren(...items);
  }

  attachmentRejections.replaceChildren(
    ...rejections.map(({ message }) => alertOf(message))
  );
});

const form = find(document, "#request-form", HTMLFormElement);

const send = find(document, "#request-send", HTMLButtonElement);

const outcome = find(document, "#request-outcome", HTMLElement);

const sentTemplate = find(
  document,
  "#request-sent-template",
  HTMLTemplateElement
);

const problem = alertOf("");

problem.id = "request-problem";

const showProblem = (text: string) => {
  problem.textContent = text;

  if (text === "") {
    problem.remove();
  } else {
    send.before(problem);
  }
};

const showSent = ({ attachments: sentFiles, number }: SentRequest) => {
  const confirmation = find(
    document.importNode(sentTemplate.content, true),
    "#request-sent",
    HTMLElement
  );

  find(confirmation, "[data-title]", HTMLElement).textContent =
    `Request #${number} sent with ${sentFiles.length} ${sentFiles.length === 1 ? "attachment" : "attachments"}`;
  find(confirmation, "[data-attachments]", HTMLElement).append(
    ...sentFiles.map(({ caption, name }) => {
      const item = document.createElement("li");
      const note = document.createElement("span");

      note.className = "text-green-700";
      note.textContent = caption === "" ? "" : ` · ${caption}`;
      item.append(name, note);

      return item;
    })
  );
  outcome.replaceChildren(confirmation);
};

const sendRequest = async () => {
  const { completed, failed } = await uploads.upload();

  if (failed.length > 0) {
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

  for (const file of completed) {
    uploads.remove(file.id);
  }

  for (const file of uploads.getSnapshot().files) {
    if (file.status === "canceled") {
      uploads.remove(file.id);
    }
  }

  uploads.dismissRejection();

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
