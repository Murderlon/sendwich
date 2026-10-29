// @effect-diagnostics-next-line asyncFunction:off -- Next route handlers are async functions
export const POST = async (request: Request) => {
  const form = await request.formData();
  const file = form.get("file");

  if (!(file instanceof File)) {
    return Response.json(
      { message: "Send the upload as the file field of a multipart body." },
      { status: 400 }
    );
  }

  const fields = [...form.entries()].flatMap(([name, value]) =>
    value instanceof File ? [] : [`${name}=${JSON.stringify(value)}`]
  );

  process.stdout.write(
    `received ${file.name} ${file.type} ${file.size} ${fields.join(" ")}\n`
  );

  return Response.json({
    // @effect-diagnostics-next-line cryptoRandomUUID:off -- the example backend is plain app code that names each received file
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
  });
};
