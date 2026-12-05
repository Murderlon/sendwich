import { s3Bucket } from "sendwich/server";

export const bucket = s3Bucket({
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "playground",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "playgroundsecret",
  },
  endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9010/playground",
  region: process.env.S3_REGION ?? "us-east-1",
});

export const secret =
  process.env.SENDWICH_SECRET ??
  "playground secret, set SENDWICH_SECRET in production";
