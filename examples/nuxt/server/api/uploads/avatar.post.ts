import { avatars } from "../../avatar-uploads";

export default defineEventHandler((event) =>
  avatars(toWebRequest(event), { user: event.context.user ?? null })
);
