import http from "node:http";
import mongoose from "mongoose";
import { env } from "./config/env";
import { connectDb } from "./infra/db";
import { logger } from "./infra/logger";
import { startWorker, stopWorker } from "./infra/queue";
import { closeRedis } from "./infra/redis";
import { closeSocket, initSocket } from "./infra/socket";
import { initTelemetry } from "./infra/telemetry";

async function main() {
  await initTelemetry();
  const { createApp } = await import("./app");
  const { syncPermissions } = await import("./modules/identity/setup");
  const { startSimulator } = await import("./modules/tracking/simulator");
  await connectDb();
  await mongoose.connection.syncIndexes().catch(() => undefined);
  await syncPermissions();
  if (env.demoData) {
    const { Company } = await import("./modules/identity/models");
    if (!(await Company.estimatedDocumentCount())) {
      const { seedDemo } = await import("./seed/demo");
      await seedDemo();
    }
  }
  const server = http.createServer(createApp());
  initSocket(server);
  await startWorker();
  startSimulator();
  server.listen(env.port, () => logger.info(`API on http://localhost:${env.port}`));

  const stop = async () => {
    logger.info("Shutting down");
    server.close();
    await closeSocket();
    await stopWorker();
    await closeRedis();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  logger.error(e, "Failed to start");
  process.exit(1);
});
