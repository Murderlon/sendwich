import type { RequestHandler } from "./$types.js";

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
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    ticketId: form.get("ticketId"),
  });
};
