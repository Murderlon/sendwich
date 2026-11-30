import type { Handle } from "@sveltejs/kit/hooks";

export const handle: Handle = ({ event, resolve }) => {
  event.locals.user =
    event.cookies.get("signed-out") === "1" ? null : { id: "demo-user" };

  return resolve(event);
};
