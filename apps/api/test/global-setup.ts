import { MongoMemoryReplSet } from "mongodb-memory-server";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { mongoCompat } = require("../../../scripts/mongo-compat.cjs");

export default async function () {
  const { version } = mongoCompat();
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" }, binary: { version } });
  (globalThis as any).__RS__ = rs;
  process.env.MONGO_URL = rs.getUri("logitrack_test");
  process.env.NODE_ENV = "test";
  process.env.QUEUE_MODE = "inline";
  process.env.REDIS_URL = "";
  process.env.UPLOAD_DIR = require("node:path").join(require("node:os").tmpdir(), `logitrack-test-${process.pid}`);
}
