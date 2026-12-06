import pino from "pino";
import { env } from "../config/env";

export const logger = pino({
  level: env.isTest ? "silent" : process.env.LOG_LEVEL ?? "info",
  transport: process.env.NODE_ENV === "production" || env.isTest ? undefined : { target: "pino-pretty", options: { singleLine: true, ignore: "pid,hostname" } },
});
