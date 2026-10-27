import { uploadRouter } from "../upload";

export default defineEventHandler(
  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and the handler only returns the router's Promise
  (event) => uploadRouter.fetch(toWebRequest(event), { context: () => ({}) })
);
