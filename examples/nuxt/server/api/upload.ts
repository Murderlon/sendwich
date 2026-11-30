const textOf = (value: FormDataEntryValue | null) =>
  value === null || value instanceof File || value === "" ? "none" : value;

export default defineEventHandler(async (event) => {
  const form = await toWebRequest(event).formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    throw createError({
      message: "Send the upload as the file field of a multipart body.",
      statusCode: 400,
    });
  }

  process.stdout.write(
    `received ${file.name} ticket=${textOf(form.get("ticketId"))} caption=${textOf(form.get("caption"))}\n`
  );

  return {
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
  };
});
