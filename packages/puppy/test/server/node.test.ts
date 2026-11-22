// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test mounts the route on a real node:http server, as an app on Node does
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test mounts the route on a real node:http server, as an app on Node does
import type * as Http from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the test builds request bodies as the Node streams a server reads
import { Readable } from "node:stream";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type {
  Authorization,
  NodeListener,
  NodeRequest,
  UploadBatch,
} from "puppy/server";
import { s3Handler, toNodeHandler } from "puppy/server";
import { vi } from "vitest";

const bucket = {
  credentials: {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  },
  endpoint: "https://photos.s3.us-east-1.amazonaws.com",
  region: "us-east-1",
};

const start = {
  files: [{ name: "me.png", relativePath: null, size: 10, type: "image/png" }],
  type: "start",
};

const avatars = <Context>(
  authorize: (
    batch: UploadBatch<undefined>,
    context: Context
  ) => Authorization | Promise<Authorization>
) =>
  s3Handler({
    accept: ["image/*"],
    authorize,
    bucket,
    name: "avatars",
    secret: "a test secret that is at least 32 bytes long",
  });

const keyed = (owner: string): Authorization => ({
  key: (file) => `avatars/${owner}/${file.name}`,
  owner,
});

const serving = (listener: Http.RequestListener) =>
  Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const server = createServer(listener);

      server.listen(0, "127.0.0.1", () => {
        resume(Effect.succeed(server));
      });
    }),
    (server) =>
      Effect.callback<undefined>((resume) => {
        server.close(() => {
          resume(Effect.undefined);
        });
      })
  ).pipe(
    Effect.map((server) => {
      const { port } = Schema.decodeUnknownSync(
        Schema.Struct({ port: Schema.Int })
      )(server.address());

      return `http://127.0.0.1:${port}/api/uploads/avatar?from=page`;
    })
  );

const posted = (
  url: string,
  headers: Readonly<Record<string, string>> = {},
  body: string = JSON.stringify(start)
) =>
  Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test sends a real HTTP request to the node:http server, as the browser does
    fetch(url, {
      body,
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    }).then((response) =>
      response.text().then((text) => ({
        body: text,
        status: response.status,
        type: response.headers.get("content-type"),
      }))
    )
  );

const keysOf = (body: string) =>
  Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        files: Schema.Array(Schema.Struct({ key: Schema.String })),
      })
    )
  )(body).files.map(({ key }) => key);

const parsingFirst =
  (
    parse: (raw: Buffer) => Buffer | Schema.Json,
    handler: NodeListener
  ): Http.RequestListener =>
  (incoming, outgoing) => {
    const chunks: Uint8Array[] = [];

    incoming.on("data", (chunk: Uint8Array) => {
      chunks.push(chunk);
    });
    incoming.on("end", () => {
      handler(
        Object.assign(incoming, { body: parse(Buffer.concat(chunks)) }),
        outgoing
      );
    });
  };

const mountedAt =
  (prefix: string, handler: NodeListener): Http.RequestListener =>
  (incoming, outgoing) => {
    const originalUrl = incoming.url ?? "/";

    handler(
      Object.assign(incoming, {
        originalUrl,
        url: originalUrl.slice(prefix.length),
      }),
      outgoing
    );
  };

interface Written {
  readonly status: number;
  readonly body: string;
}

const servedDirectly = (listener: NodeListener, incoming: NodeRequest) =>
  Effect.callback<Written>((resume) => {
    let status = 0;

    listener(incoming, {
      end: (body) => {
        resume(
          Effect.succeed({ body: new TextDecoder().decode(body), status })
        );
      },
      headersSent: false,
      writeHead: (code) => {
        status = code;
      },
    });
  });

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const startBody = new TextEncoder().encode(JSON.stringify(start));

const brokenOff = (sent: Uint8Array) => {
  const body = Readable.from([sent]);

  body.destroy(new Error("aborted"));

  return body;
};

describe("toNodeHandler", () => {
  it.live(
    "answers what the route answers on node:http, and hands the route the URL, method and headers the client sent",
    () =>
      Effect.gen(function* nodeRoute() {
        const seen: (string | null)[][] = [];

        const route = avatars(({ request }) => {
          seen.push([
            request.method,
            request.url,
            request.headers.get("x-trace"),
          ]);

          return keyed("user-1");
        });

        const url = yield* serving(toNodeHandler(route));

        const answer = yield* posted(url, { "x-trace": "t-1" });

        expect([
          answer.status,
          answer.type,
          keysOf(answer.body),
          seen,
        ]).toStrictEqual([
          200,
          "application/json",
          ["avatars/user-1/me.png"],
          [["POST", url, "t-1"]],
        ]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "passes the context it derives from the Node request as the route's second argument",
    () =>
      Effect.gen(function* contextRoute() {
        const route = avatars((_batch, { user }: { readonly user: string }) =>
          keyed(user)
        );

        const url = yield* serving(
          toNodeHandler(route, {
            context: (incoming: Http.IncomingMessage) =>
              Promise.resolve({ user: String(incoming.headers["x-user"]) }),
          })
        );

        expect(
          keysOf((yield* posted(url, { "x-user": "user-7" })).body)
        ).toStrictEqual(["avatars/user-7/me.png"]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "reads a body that a JSON body parser already consumed, as Express's express.json() leaves it",
    () =>
      Effect.gen(function* parsedBody() {
        const url = yield* serving(
          parsingFirst(
            (raw) => decodeJson(raw.toString("utf-8")),
            toNodeHandler(avatars(() => keyed("user-1")))
          )
        );

        expect(keysOf((yield* posted(url)).body)).toStrictEqual([
          "avatars/user-1/me.png",
        ]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "hands what the route threw to Express's next unchanged, and writes nothing itself",
    () =>
      Effect.gen(function* nextError() {
        const thrown = new Error("the user table is down");
        const passed: unknown[] = [];

        const handler = toNodeHandler(avatars(() => Promise.reject(thrown)));

        const url = yield* serving((incoming, outgoing) => {
          handler(incoming, outgoing, (error) => {
            passed.push(error);
            outgoing.writeHead(503).end("from the framework");
          });
        });

        const answer = yield* posted(url);

        expect([answer.status, answer.body, passed]).toStrictEqual([
          503,
          "from the framework",
          [thrown],
        ]);
        expect(passed[0]).toBe(thrown);
      }).pipe(Effect.scoped)
  );

  it.live(
    "reads a body that a raw body parser already read into a Buffer, as Express's express.raw() leaves it",
    () =>
      Effect.gen(function* rawBody() {
        const url = yield* serving(
          parsingFirst(
            (raw) => raw,
            toNodeHandler(avatars(() => keyed("user-1")))
          )
        );

        expect(keysOf((yield* posted(url)).body)).toStrictEqual([
          "avatars/user-1/me.png",
        ]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "hands the route the full URL of a router mounted under a prefix, as Express keeps it in originalUrl",
    () =>
      Effect.gen(function* mountedRoute() {
        const seen: string[] = [];

        const route = avatars(({ request }) => {
          seen.push(request.url);

          return keyed("user-1");
        });

        const url = yield* serving(
          mountedAt("/api/uploads", toNodeHandler(route))
        );

        yield* posted(url);

        expect(seen).toStrictEqual([url]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "hands the route an https URL for a request that came in over TLS",
    () =>
      Effect.gen(function* tlsRoute() {
        const seen: string[] = [];

        const route = avatars(({ request }) => {
          seen.push(request.url);

          return keyed("user-1");
        });

        const written = yield* servedDirectly(
          toNodeHandler(route),
          Object.assign(Readable.from([startBody]), {
            headers: {
              "content-type": "application/json",
              host: "uploads.example.com",
            },
            method: "POST",
            socket: { encrypted: true },
            url: "/api/uploads/avatar",
          })
        );

        expect([seen, written.status]).toStrictEqual([
          ["https://uploads.example.com/api/uploads/avatar"],
          200,
        ]);
      })
  );

  it.live(
    "answers 400 with no body when the request body breaks off while it reads, and never runs the route",
    () =>
      Effect.gen(function* brokenBody() {
        const authorized: unknown[] = [];

        const written = yield* servedDirectly(
          toNodeHandler(
            avatars((batch) => {
              authorized.push(batch);

              return keyed("user-1");
            })
          ),
          Object.assign(brokenOff(startBody.slice(0, 10)), {
            headers: { "content-type": "application/json" },
            method: "POST",
            url: "/api/uploads/avatar",
          })
        );

        expect([written, authorized]).toStrictEqual([
          { body: "", status: 400 },
          [],
        ]);
      })
  );

  it.live(
    "stops reading a body past 16 MiB and answers 413 with a refusal, and never runs the route",
    () =>
      Effect.gen(function* largeBody() {
        const authorized: unknown[] = [];

        const url = yield* serving(
          toNodeHandler(
            avatars((batch) => {
              authorized.push(batch);

              return keyed("user-1");
            })
          )
        );

        const answer = yield* posted(url, {}, "x".repeat(16 * 1024 ** 2 + 1));

        expect([
          answer.status,
          answer.type,
          JSON.parse(answer.body),
          authorized,
        ]).toStrictEqual([
          413,
          "application/json",
          {
            code: "bad_input",
            detail:
              "puppy/server stopped reading the request body past 16777216 bytes (16 MiB). s3Upload sends every file of a batch in one request, so only a batch of tens of thousands of files, or thousands with large meta, reaches this. Upload fewer files at once, or keep meta small.",
            message: "The upload was refused. Check the file and try again.",
          },
          [],
        ]);
      }).pipe(Effect.scoped)
  );

  it.live("reads a body of exactly 16 MiB", () =>
    Effect.gen(function* fullBody() {
      const url = yield* serving(toNodeHandler(avatars(() => keyed("user-1"))));

      const body = JSON.stringify(start);

      expect(
        keysOf(
          (yield* posted(
            url,
            {},
            `${body}${" ".repeat(16 * 1024 ** 2 - body.length)}`
          )).body
        )
      ).toStrictEqual(["avatars/user-1/me.png"]);
    }).pipe(Effect.scoped)
  );

  it.live(
    "keeps a node:http server up when the route throws, answers 500 with no body, and logs what it threw with console.error",
    () =>
      Effect.gen(function* plainError() {
        const thrown = new Error("the user table is down");
        const unhandled: unknown[] = [];
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});

        const record = (cause: unknown) => {
          unhandled.push(cause);
        };

        process.on("unhandledRejection", record);

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            process.off("unhandledRejection", record);
            logged.mockRestore();
          })
        );

        const url = yield* serving(
          toNodeHandler(avatars(() => Promise.reject(thrown)))
        );

        const first = yield* posted(url);
        const second = yield* posted(url);

        expect([
          first.status,
          first.body,
          second.status,
          logged.mock.calls,
          unhandled,
        ]).toStrictEqual([500, "", 500, [[thrown], [thrown]], []]);
      }).pipe(Effect.scoped)
  );

  it.live(
    "hands what the route threw on node:http to onError instead of console.error",
    () =>
      Effect.gen(function* reportedError() {
        const thrown = new Error("the user table is down");
        const reported: unknown[] = [];

        const url = yield* serving(
          toNodeHandler(
            avatars(() => Promise.reject(thrown)),
            {
              onError: (cause) => {
                reported.push(cause);
              },
            }
          )
        );

        const answer = yield* posted(url);

        expect([answer.status, reported]).toStrictEqual([500, [thrown]]);
        expect(reported[0]).toBe(thrown);
      }).pipe(Effect.scoped)
  );

  it.live(
    "keeps a node:http server up when onError throws, and logs what the route threw beside what onError threw with console.error",
    () =>
      Effect.gen(function* throwingReporter() {
        const thrown = new Error("the user table is down");
        const reporterBroke = new Error("the log shipper is down");
        const escaped: unknown[] = [];
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});

        const record = (cause: unknown) => {
          escaped.push(cause);
        };

        process.on("unhandledRejection", record);
        process.on("uncaughtException", record);

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            process.off("unhandledRejection", record);
            process.off("uncaughtException", record);
            logged.mockRestore();
          })
        );

        const url = yield* serving(
          toNodeHandler(
            avatars(() => Promise.reject(thrown)),
            {
              onError: () => {
                throw reporterBroke;
              },
            }
          )
        );

        const first = yield* posted(url);
        const second = yield* posted(url);

        expect([
          first.status,
          second.status,
          logged.mock.calls,
          escaped,
        ]).toStrictEqual([
          500,
          500,
          [
            [thrown, reporterBroke],
            [thrown, reporterBroke],
          ],
          [],
        ]);
      }).pipe(Effect.scoped)
  );
});
