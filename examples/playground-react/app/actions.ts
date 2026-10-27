"use server";

import { revalidatePath } from "next/cache";

import { saved } from "../server/saved";
import { uploadRouter } from "../server/uploads";

// @effect-diagnostics-next-line asyncFunction:off -- Next server actions are async functions
export const saveProfile = async (form: FormData) => {
  const avatar = await uploadRouter.files.avatar.verify(form.get("avatar"));

  if (avatar.claims.userId !== "playground-user") {
    throw new Error("This avatar was uploaded for another user.");
  }

  process.stdout.write(`saveProfile key=${avatar.key}\n`);
  saved.avatar.url = avatar.url ?? "";
  revalidatePath("/");
};

// @effect-diagnostics-next-line asyncFunction:off -- Next server actions are async functions
export const saveAttachments = async (
  ticketId: string,
  refs: readonly string[]
) => {
  const files = await uploadRouter.files.attachments.verifyAll(refs, {
    max: 10,
    min: 1,
  });

  process.stdout.write(
    `saveAttachments ticket=${ticketId} refs=${refs.length} keys=${files.map(({ key }) => key).join(",")}\n`
  );
  saved.attachments.push(
    ...files.map(({ key, size }) => ({ key, size, ticketId }))
  );
  revalidatePath("/");
};
