import type { Authorization, VerifiedUpload } from "puppy/server";
import { s3Handler } from "puppy/server";
import { vi } from "vitest";

export const app = "https://app.example.com/api/uploads";

export const bucket = "https://photos.s3.us-east-1.amazonaws.com";

export interface Seen {
  readonly credentials: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: string;
  readonly place: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: string;
}

export const routeOptions = <Meta = undefined>(
  authorize: () => Authorization<Meta>
) => ({
  authorize,
  bucket: {
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
    endpoint: bucket,
    region: "us-east-1",
  },
  maxSize: "20MiB" as const,
  name: "avatars",
  secret: "a test secret that is at least 32 bytes long",
});

export const routeFor = (authorize: () => Authorization) =>
  s3Handler(routeOptions(authorize));

export const confirmingRoute = (saved: VerifiedUpload[]) =>
  s3Handler({
    ...routeOptions(() => ({
      key: (file) => `avatars/user-1/${file.name}`,
      owner: "user-1",
    })),
    onUploaded: ({ object, owner }) => {
      saved.push(object);

      return { avatar: `${owner}:${object.key}` };
    },
  });

export const s3Answer = (request: Request, url: URL) => {
  if (url.searchParams.has("uploads")) {
    return new Response(
      "<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>"
    );
  }

  if (request.method === "POST") {
    return new Response(
      "<CompleteMultipartUploadResult><Key>k</Key></CompleteMultipartUploadResult>"
    );
  }

  return new Response(null, {
    headers: { etag: `"${url.searchParams.get("partNumber") ?? "whole"}"` },
    status: request.method === "DELETE" ? 204 : 200,
  });
};

export const serve = (
  route: (request: Request) => Promise<Response>,
  s3: (request: Request, url: URL) => Response = s3Answer
) => {
  const seen: Seen[] = [];

  vi.stubGlobal("fetch", (input: Request | URL, init?: RequestInit) => {
    const request = new Request(input, init);

    return request
      .clone()
      .text()
      .then((body) => {
        const url = new URL(request.url);

        seen.push({
          body,
          credentials: request.credentials,
          headers: Object.fromEntries(request.headers),
          method: request.method,
          place: `${url.origin}${url.pathname}`,
          query: Object.fromEntries(
            [...url.searchParams].filter(
              ([name]) =>
                !name.startsWith("X-Amz-") || name === "X-Amz-SignedHeaders"
            )
          ),
        });

        return url.origin === new URL(app).origin
          ? route(request)
          : s3(request, url);
      });
  });

  return seen;
};

export const storedAs = (seen: readonly Seen[], url: URL) => {
  const parts = new Map(
    seen.flatMap(({ body, method, place, query }) =>
      method === "PUT" && place === `${url.origin}${url.pathname}`
        ? [[query.partNumber ?? "whole", body.length] as const]
        : []
    )
  );

  return new Response(null, {
    headers: {
      "content-length": String(
        [...parts.values()].reduce((total, length) => total + length, 0)
      ),
      "content-type": "text/plain",
    },
  });
};

export const storing =
  (seen: readonly Seen[]) => (request: Request, url: URL) =>
    request.method === "HEAD" ? storedAs(seen, url) : s3Answer(request, url);

export const typeOf = ({ body }: Seen) =>
  body.startsWith("{")
    ? (/"type":"(?<type>\w+)"/u.exec(body)?.groups?.type ?? "")
    : "";

export const operationOf = ({ body }: Seen) =>
  /"operation":"(?<operation>\w+)"/u.exec(body)?.groups?.operation ?? "";

export const routeRequests = (seen: readonly Seen[]) =>
  seen.filter(({ place }) => place === app);

export const s3Requests = (seen: readonly Seen[]) =>
  seen.filter(({ place }) => place !== app);

export const routeLog = (seen: readonly Seen[]) =>
  routeRequests(seen).map((request) => [typeOf(request), operationOf(request)]);

export const s3Log = (seen: readonly Seen[]) =>
  s3Requests(seen).map(({ method, query }) =>
    [
      method,
      ...Object.keys(query).filter((name) => name !== "X-Amz-SignedHeaders"),
    ].join(" ")
  );
