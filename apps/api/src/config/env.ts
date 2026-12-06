import path from "node:path";

const root = path.resolve(__dirname, "../../../..");

export const env = {
  port: Number(process.env.PORT ?? 4300),
  mongoUrl: process.env.MONGO_URL ?? "mongodb://127.0.0.1:27300/logitrack?replicaSet=rs0",
  redisUrl: process.env.REDIS_URL || "",
  /** inline: jobs run in-process right after commit (tests, or no Redis). bullmq: Redis-backed queue with retries. */
  queueMode: (process.env.QUEUE_MODE ?? (process.env.REDIS_URL ? "bullmq" : "inline")) as "inline" | "bullmq",
  jwtSecret: new TextEncoder().encode(process.env.JWT_SECRET ?? "dev-only-secret-change-me-0123456789abcdef"),
  accessTtlSec: 15 * 60,
  refreshTtlDays: 30,
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:3300",
  googleMapsKey: process.env.GOOGLE_MAPS_API_KEY || "",
  s3Bucket: process.env.S3_BUCKET || "",
  s3Region: process.env.S3_REGION || "eu-central-1",
  uploadDir: process.env.UPLOAD_DIR ?? path.join(root, ".local/uploads"),
  sentryDsn: process.env.SENTRY_DSN || "",
  otelEndpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || "",
  simulator: (process.env.SIMULATOR ?? "off") as "demo" | "off",
  demoData: process.env.DEMO_DATA !== "off",
  isTest: process.env.NODE_ENV === "test",
};
