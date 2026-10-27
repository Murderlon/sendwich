// @effect-diagnostics-next-line nodeBuiltinImport:off -- the fixture constructs a real Express HTTP server
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- this test fixture describes the Node HTTP boundary
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";

import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

type Handler = (
  request: IncomingMessage,
  response: ServerResponse
) => void | Promise<void>;

type Middleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void
) => void;

interface ExpressApp {
  (request: IncomingMessage, response: ServerResponse): void;
  set: (setting: string, value: boolean) => ExpressApp;
  use: {
    (path: string, handler: Handler): ExpressApp;
    (middleware: Middleware): ExpressApp;
  };
}

interface ExpressFactory {
  (): ExpressApp;
  json: () => Middleware;
}

export const expressServer = (
  upload: Handler,
  files: Handler,
  { parseBody = false, trustProxy = false } = {}
) => {
  const runtime: unknown = createRequire(import.meta.url)("express");

  const express = Schema.decodeUnknownSync(
    Schema.declare<ExpressFactory>(
      (input): input is ExpressFactory =>
        Predicate.isFunction(input) &&
        "json" in input &&
        Predicate.isFunction(input.json)
    )
  )(runtime);

  const app = express();
  app.set("trust proxy", trustProxy);

  if (parseBody) {
    app.use(express.json());
  }

  app.use("/api/upload", upload);
  app.use("/files", files);

  return createServer(app);
};
