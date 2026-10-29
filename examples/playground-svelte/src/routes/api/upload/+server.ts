import type { RequestHandler } from "./$types.js";

// @effect-diagnostics-next-line asyncFunction:off -- SvelteKit request handlers are async functions
export const POST: RequestHandler = async ({ request }) => {
  const form = await request.formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    return Response.json(
      { message: "Send the upload as the file field of a multipart body." },
      { status: 400 }
    );
  }

  return Response.json({
    caption: form.get("caption"),
    // @effect-diagnostics-next-line cryptoRandomUUID:off -- the example backend is plain app code that names each received file
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    ticketId: form.get("ticketId"),
  });
};
