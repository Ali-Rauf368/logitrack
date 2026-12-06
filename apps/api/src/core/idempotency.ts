import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import mongoose, { Schema } from "mongoose";
import { badRequest, conflict } from "./errors";

/**
 * Idempotency-Key support for POSTs that must not happen twice (bookings, payments, driver sync).
 * The first request claims the key; retries with the same key and body get the stored response;
 * the same key with a different body is rejected; a retry while the first is still running gets 409.
 */
const keySchema = new Schema({
  scope: { type: String, required: true },
  key: { type: String, required: true },
  requestHash: String,
  status: { type: String, enum: ["in_progress", "done"], default: "in_progress" },
  response: { code: Number, body: Schema.Types.Mixed },
  createdAt: { type: Date, default: Date.now },
});
keySchema.index({ scope: 1, key: 1 }, { unique: true });
keySchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });
export const IdempotencyKey = mongoose.model("IdempotencyKey", keySchema, "idempotency_keys");

export function idempotent(opts: { required?: boolean } = {}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const key = req.header("Idempotency-Key");
    if (!key) {
      if (opts.required) throw badRequest("Idempotency-Key header is required");
      return next();
    }
    if (key.length < 8 || key.length > 100) throw badRequest("Idempotency-Key must be 8–100 characters");
    const scope = `${req.ctx.companyId}:${req.ctx.userId}:${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    const requestHash = createHash("sha256").update(JSON.stringify(req.body ?? {})).digest("hex");
    try {
      await IdempotencyKey.create({ scope, key, requestHash });
    } catch (e: any) {
      if (e?.code !== 11000) throw e;
      const prev = await IdempotencyKey.findOne({ scope, key });
      if (!prev) throw conflict("Please retry");
      if (prev.requestHash !== requestHash) throw conflict("This Idempotency-Key was already used with a different request", "idempotency_mismatch");
      if (prev.status === "in_progress") throw conflict("The original request is still being processed", "idempotency_in_progress");
      res.setHeader("Idempotent-Replayed", "true");
      return res.status(prev.response!.code!).json(prev.response!.body);
    }
    const json = res.json.bind(res);
    res.json = (b: unknown) => {
      // Only successful results are stored; on failure the key is released so the client can retry.
      if (res.statusCode < 400) void IdempotencyKey.updateOne({ scope, key }, { status: "done", response: { code: res.statusCode, body: b } }).catch(() => undefined);
      else void IdempotencyKey.deleteOne({ scope, key }).catch(() => undefined);
      return json(b);
    };
    next();
  };
}
