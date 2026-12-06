import IORedis from "ioredis";
import { env } from "../config/env";

let conn: IORedis | null = null;
export function redis(): IORedis | null {
  if (!env.redisUrl) return null;
  conn ??= new IORedis(env.redisUrl, { maxRetriesPerRequest: null });
  return conn;
}
export async function closeRedis() {
  await conn?.quit().catch(() => undefined);
  conn = null;
}
