import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

const credentialsSchema = Schema.Struct({
  accessKeyId: Schema.NonEmptyString,
  region: Schema.NonEmptyString,
  secretAccessKey: Schema.NonEmptyString,
  service: Schema.NonEmptyString,
  sessionToken: Schema.optionalKey(Schema.String),
});

const requestSchema = Schema.Struct({
  expiresIn: Schema.Int.check(
    Schema.isBetween({ maximum: 604_800, minimum: 1 })
  ),
  method: Schema.NonEmptyString,
  query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  url: Schema.instanceOf(URL),
});

const uriEscape = (value: string) =>
  encodeURIComponent(value)
    .replaceAll("!", "%21")
    .replaceAll("'", "%27")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("*", "%2A");

export const objectUrl = (endpoint: URL, key: string): URL => {
  const url = new URL(endpoint);
  const escaped = key.replace(/^\/+/u, "").split("/").map(uriEscape).join("/");

  url.pathname = `${url.pathname.replace(/\/$/u, "")}/${escaped}`;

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
  credentials: typeof credentialsSchema.Type,
  request: typeof requestSchema.Type
) {
  const config = yield* Schema.decodeEffect(credentialsSchema)(credentials);

  const parsed = yield* Schema.decodeEffect(requestSchema)(request);

  const url = new URL(parsed.url);

  const datetime = DateTime.formatIso(yield* DateTime.now).replaceAll(
    /[:-]|\.\d{3}/gu,
    ""
  );

  const date = datetime.slice(0, 8);
  const scope = `${date}/${config.region}/${config.service}/aws4_request`;

  for (const [name, value] of Object.entries(parsed.query ?? {})) {
    url.searchParams.set(name, value);
  }

  url.searchParams.delete("X-Amz-Signature");
  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set("X-Amz-Credential", `${config.accessKeyId}/${scope}`);
  url.searchParams.set("X-Amz-Date", datetime);
  url.searchParams.set("X-Amz-Expires", String(parsed.expiresIn));
  url.searchParams.set("X-Amz-SignedHeaders", "host");

  if (config.sessionToken !== undefined) {
    url.searchParams.set("X-Amz-Security-Token", config.sessionToken);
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
    parsed.method,
    url.pathname,
    query,
    `host:${url.host}\n`,
    "host",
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
    new TextEncoder().encode(`AWS4${config.secretAccessKey}`).buffer,
    date
  );

  const regionKey = yield* hmac(dateKey, config.region);

  const serviceKey = yield* hmac(regionKey, config.service);

  const signingKey = yield* hmac(serviceKey, "aws4_request");

  const signature = yield* hmac(signingKey, toSign);

  url.search = `${query}&X-Amz-Signature=${hex(signature)}`;

  return url;
});
