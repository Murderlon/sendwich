declare module "h3" {
  interface H3EventContext {
    user?: { readonly id: string } | null;
  }
}

export default defineEventHandler((event) => {
  event.context.user =
    getCookie(event, "signed-out") === "1" ? null : { id: "demo-user" };
});
