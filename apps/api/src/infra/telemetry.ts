import { env } from "../config/env";
import { logger } from "./logger";

/** Sentry error reporting and OpenTelemetry tracing, each enabled only when configured. */
export async function initTelemetry() {
  if (env.otelEndpoint) {
    const { NodeSDK } = await import("@opentelemetry/sdk-node");
    const { OTLPTraceExporter } = await import("@opentelemetry/exporter-trace-otlp-http");
    const { HttpInstrumentation } = await import("@opentelemetry/instrumentation-http");
    const { ExpressInstrumentation } = await import("@opentelemetry/instrumentation-express");
    new NodeSDK({ serviceName: "logitrack-api", traceExporter: new OTLPTraceExporter({ url: `${env.otelEndpoint}/v1/traces` }), instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()] }).start();
    logger.info("OpenTelemetry tracing enabled");
  }
  if (env.sentryDsn) {
    const Sentry = await import("@sentry/node");
    Sentry.init({ dsn: env.sentryDsn, tracesSampleRate: 0.1, environment: process.env.NODE_ENV ?? "development" });
    logger.info("Sentry enabled");
  }
}

export async function captureError(err: unknown) {
  if (!env.sentryDsn) return;
  const Sentry = await import("@sentry/node");
  Sentry.captureException(err);
}
