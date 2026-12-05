import { s3Bucket } from "sendwich/server";

const { env } = process;

export const bucket = s3Bucket({
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY_ID ?? "playground",
    secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "playgroundsecret",
  },
  endpoint: env.S3_ENDPOINT ?? "http://localhost:9010/playground",
  region: env.S3_REGION ?? "us-east-1",
});

export const secret =
  env.SENDWICH_SECRET ?? "playground secret, set SENDWICH_SECRET in production";
