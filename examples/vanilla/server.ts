import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buffer } from "node:stream/consumers";

import { createServer as createVite } from "vite";

import { avatars, savedAvatar } from "./server/avatar-uploads.ts";
import { createRequest, saveAttachment } from "./server/support.ts";

const api = async (request: Request) => {
  const signedOut = /(?:^|;\s*)signed-out=1(?:;|$)/u.test(
    request.headers.get("cookie") ?? ""
  );

  const user = signedOut ? null : { id: "demo-user" };

  switch (`${request.method} ${new URL(request.url).pathname}`) {
    case "GET /api/account": {
      return Response.json({ avatar: await savedAvatar(user), user });
    }

    case "POST /api/attachments": {
      return await saveAttachment(request, user);
    }

    case "POST /api/requests": {
      const reply = createRequest(await request.formData(), user);

      return Response.json(reply, { status: "message" in reply ? 400 : 200 });
    }

    case "POST /api/uploads/avatar": {
      return await avatars(request, { user });
    }

    default: {
      return Response.json({ message: "Not found" }, { status: 404 });
    }
  }
};

const server = createServer();

const vite = await createVite({
  server: { hmr: { server }, middlewareMode: true },
});

const requestOf = async (incoming: IncomingMessage) => {
  const method = incoming.method ?? "GET";

  return new Request(`http://${incoming.headers.host}${incoming.url}`, {
    body: method === "GET" || method === "HEAD" ? null : await buffer(incoming),
    headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]]
    ),
    method,
  });
};

const respond = async (incoming: IncomingMessage, outgoing: ServerResponse) => {
  try {
    const response = await api(await requestOf(incoming));

    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    if (outgoing.destroyed || outgoing.headersSent) {
      return;
    }

    process.stderr.write(`${String(error)}\n`);
    outgoing.writeHead(500).end();
  }
};

server.on("request", (incoming, outgoing) => {
  if (incoming.url?.startsWith("/api/") === true) {
    void respond(incoming, outgoing);
  } else {
    vite.middlewares(incoming, outgoing);
  }
});

const host = process.env.HOST ?? "localhost";

const port = Number(process.env.PORT ?? 5173);

server.listen(port, host, () => {
  process.stdout.write(`Local: http://${host}:${port}/\n`);
});
