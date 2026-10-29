import { objectUrl, presign } from "../../src/client/sigv4.js";

export const sign = (
  method: string,
  key: string,
  query: Readonly<Record<string, string>> = {}
) =>
  presign(
    {
      accessKeyId: "puppyminio",
      region: "us-east-1",
      secretAccessKey: "puppyminiosecret",
      service: "s3",
    },
    {
      expiresIn: 60,
      method,
      query,
      url: objectUrl(new URL("http://localhost:9002/puppy"), key),
    }
  );
