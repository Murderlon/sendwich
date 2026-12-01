import { savedAvatar } from "../avatar-uploads";

export default defineEventHandler(async (event) => ({
  saved: await savedAvatar(event.context.user ?? null),
}));
