import type { Handle } from "@sveltejs/kit/hooks";

// oxlint-disable-next-line typescript/promise-function-async -- the hook hands the Promise resolve answers with to SvelteKit
export const handle: Handle = ({ event, resolve }) => {
  event.locals.user =
    event.cookies.get("signed-out") === "1" ? null : { id: "demo-user" };

  return resolve(event);
};
