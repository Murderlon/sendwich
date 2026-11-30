import { saveAttachment } from "../support";

export default defineEventHandler((event) =>
  saveAttachment(toWebRequest(event), event.context.user ?? null)
);
