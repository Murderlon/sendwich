import { attachmentRules } from "../src/rules.ts";

interface Attachment {
  readonly id: string;
  readonly name: string;
  readonly owner: string;
  readonly size: number;
  readonly type: string;
  readonly caption: string;
}

interface SupportRequest {
  readonly number: number;
  readonly subject: string;
  readonly message: string;
  readonly attachments: readonly Attachment[];
}

export interface SentRequest {
  readonly number: number;
  readonly subject: string;
  readonly attachments: readonly Pick<Attachment, "caption" | "id" | "name">[];
}

export type RequestReply =
  | { readonly sent: SentRequest }
  | { readonly message: string };

const attachments = new Map<string, Attachment>();

const requests: SupportRequest[] = [];

const textOf = (value: FormDataEntryValue | null) =>
  value === null || value instanceof File ? "" : value.trim();

const accepted = (claimed: string) => {
  const type = (claimed.split(";", 1)[0] ?? "").trim().toLowerCase();

  return attachmentRules.accept.some((rule) =>
    rule.endsWith("/*")
      ? type.startsWith(rule.slice(0, -1)) && !type.endsWith("+xml")
      : type === rule
  );
};

interface User {
  readonly id: string;
}

export const saveAttachment = async (request: Request, user: User | null) => {
  if (user === null) {
    return Response.json(
      { message: "Sign in to attach files." },
      { status: 401 }
    );
  }

  const form = await request.formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    return Response.json(
      { message: "Send the file as the file field of a multipart body." },
      { status: 400 }
    );
  }

  if (!accepted(file.type)) {
    return Response.json(
      { message: "Attach a PDF or an image." },
      { status: 415 }
    );
  }

  if (file.size > attachmentRules.maxSize) {
    return Response.json(
      { message: "Attach files of up to 25 MB." },
      { status: 413 }
    );
  }

  const attachment: Attachment = {
    caption: textOf(form.get("caption")),
    id: crypto.randomUUID(),
    name: file.name,
    owner: user.id,
    size: file.size,
    type: file.type,
  };

  attachments.set(attachment.id, attachment);
  process.stdout.write(
    `received ${file.name} ${file.type} ${file.size} caption=${JSON.stringify(attachment.caption)}\n`
  );

  return Response.json({ id: attachment.id, name: file.name, size: file.size });
};

export const createRequest = (
  form: FormData,
  user: User | null
): RequestReply => {
  if (user === null) {
    return { message: "Sign in to send a support request." };
  }

  const subject = textOf(form.get("subject"));
  const ids = form.getAll("attachment");

  const found = ids.flatMap((id) => {
    const attachment = attachments.get(textOf(id));

    return attachment?.owner === user.id ? [attachment] : [];
  });

  if (ids.length > attachmentRules.maxFiles) {
    return { message: "Attach up to 10 files." };
  }

  if (subject === "") {
    return { message: "Add a subject so we know what your request is about." };
  }

  if (found.length !== ids.length) {
    return { message: "An attachment is missing. Remove it and add it again." };
  }

  const request = {
    attachments: found,
    message: textOf(form.get("message")),
    number: requests.length + 1,
    subject,
  };

  requests.push(request);
  process.stdout.write(
    `request #${request.number} ${subject} attachments=${found.length}\n`
  );

  return {
    sent: {
      attachments: found.map(({ caption, id, name }) => ({
        caption,
        id,
        name,
      })),
      number: request.number,
      subject,
    },
  };
};
