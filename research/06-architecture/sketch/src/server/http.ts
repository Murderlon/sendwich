import type { Effect } from "effect";
import type { CoreRouter } from "./route.js";
import type { CoreServices } from "./services.js";

export type Action =
  | { readonly kind: "config"; readonly headOnly: boolean }
  | { readonly kind: "preflight" }
  | { readonly kind: "authorize"; readonly route: string }
  | { readonly kind: "upload"; readonly route: string }
  | { readonly kind: "reject"; readonly status: 404 | 405; readonly message: string };

export function classify(request: Request, routes: ReadonlySet<string>): Action {
  // TODO Pure: method and query only. No context, no body, no token.
  // TODO GET/HEAD with no query: config. OPTIONS: preflight. Any other query on GET is reject 404.
  // TODO POST with exactly ?route=<known>: authorize.
  // TODO PUT with exactly ?route=<known>: upload. Unknown route or extra params: reject 404. A later direct transport adds a "complete" Action here.
  // TODO Any other method: reject 405 with an Allow header naming GET, HEAD, POST, PUT, OPTIONS.
  throw new Error("not implemented");
}

export function fetchEffect(
  router: CoreRouter,
  request: Request,
  context: () => unknown | Promise<unknown>,
): Effect.Effect<Response, never, CoreServices> {
  // TODO const action = classify(request, router.routeNames); then ONE exhaustive switch (action.kind), default absurd.
  // TODO config: precomputed JSON, ETag, Cache-Control, If-None-Match 304, HEAD without body. Never context.
  // TODO preflight: validate Origin against same-origin or cors.origins, requested method and x-puppy-token header; Vary: Origin.
  // TODO authorize: Origin REQUIRED and equal to request origin or a listed cors origin, checked before context runs.
  // TODO   Then route.authorizeBatch: lazy context exactly once, authorize once, claim, sign.
  // TODO upload: verifyGrant(token, expectedRoute = action.route) and grant.target === "handler", else TokenRejected wrong_transport
  // TODO   before any storage call. CORS-checked when Origin is present. receipts.resume, then publish or finish, then respond.
  // TODO reject: a 404 or 405 Response with a bad_input-shaped body, before context. No route ran, so no formatError.
  // TODO Every CoreError reaches the client through errors.toPublic, then formatError, once. A throwing or non-JSON formatError falls back to
  // TODO redacted server data without recursion. Request signal interrupts. Defects become redacted server errors here.
  throw new Error("not implemented");
}
