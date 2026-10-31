import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";

export interface SigningKey {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly region: string;
}

export interface Presignable {
  readonly method: string;
  readonly url: URL;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly expiresIn: number;
}

const uriEscape = (value: string) =>
  encodeURIComponent(value)
    .replaceAll("!", "%21")
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");

const canonicalPath = (path: string) =>
  path.replaceAll(/%[\dA-Fa-f]{2}|[^\w\-.~%/]/gu, (match) =>
    match.startsWith("%") ? match.toUpperCase() : uriEscape(match)
  );

export const objectUrl = (endpoint: URL, key: string): URL => {
  const url = new URL(endpoint);
  const escaped = key.split("/").map(uriEscape).join("/");

  url.pathname = `${canonicalPath(url.pathname).replace(/\/$/u, "")}/${escaped}`;

  return url;
};

const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const hmac = Effect.fnUntraced(function* hmacSha256(
  key: ArrayBuffer,
  content: string
) {
  const encoder = new TextEncoder();
  const { subtle } = globalThis.crypto;

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const secret = yield* Effect.promise(() =>
    subtle.importKey("raw", key, { hash: "SHA-256", name: "HMAC" }, false, [
      "sign",
    ])
  );

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  return yield* Effect.promise(() =>
    subtle.sign("HMAC", secret, encoder.encode(content))
  );
});

export const presign = Effect.fnUntraced(function* presignRequest(
  signing: SigningKey,
  request: Presignable
) {
  const url = new URL(request.url);

  const datetime = DateTime.formatIso(yield* DateTime.now).replaceAll(
    /[:-]|\.\d{3}/gu,
    ""
  );

  const date = datetime.slice(0, 8);
  const scope = `${date}/${signing.region}/s3/aws4_request`;

  const headers = Object.entries({ ...request.headers, host: url.host })
    .map(
      ([name, value]) =>
        [name.toLowerCase(), value.trim().replaceAll(/ +/gu, " ")] as const
    )
    .toSorted(([left], [right]) => Order.String(left, right));

  const signedHeaders = headers.map(([name]) => name).join(";");

  for (const [name, value] of Object.entries(request.query ?? {})) {
    url.searchParams.set(name, value);
  }

  url.searchParams.delete("X-Amz-Signature");
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set("X-Amz-Credential", `${signing.accessKeyId}/${scope}`);
  url.searchParams.set("X-Amz-Date", datetime);
  url.searchParams.set("X-Amz-Expires", String(request.expiresIn));
  url.searchParams.set("X-Amz-SignedHeaders", signedHeaders);

  if (signing.sessionToken !== undefined) {
    url.searchParams.set("X-Amz-Security-Token", signing.sessionToken);
  }

  const query = Array.from(url.searchParams, ([name, value]) => ({
    name: uriEscape(name),
    value: uriEscape(value),
  }))
    .toSorted(
      (left, right) =>
        Order.String(left.name, right.name) ||
        Order.String(left.value, right.value)
    )
    .map(({ name, value }) => `${name}=${value}`)
    .join("&");

  const canonical = [
    request.method,
    url.pathname,
    query,
    headers.map(([name, value]) => `${name}:${value}\n`).join(""),
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  // oxlint-disable-next-line typescript/promise-function-async -- the Effect diagnostics forbid async functions, and this thunk hands WebCrypto's Promise to Effect
  const hash = yield* Effect.promise(() =>
    globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonical)
    )
  );

  const toSign = ["AWS4-HMAC-SHA256", datetime, scope, hex(hash)].join("\n");

  const dateKey = yield* hmac(
    new TextEncoder().encode(`AWS4${signing.secretAccessKey}`).buffer,
    date
  );

  const regionKey = yield* hmac(dateKey, signing.region);

  const serviceKey = yield* hmac(regionKey, "s3");

  const signingKey = yield* hmac(serviceKey, "aws4_request");

  const signature = yield* hmac(signingKey, toSign);

  url.search = `${query}&X-Amz-Signature=${hex(signature)}`;

  return url;
});
