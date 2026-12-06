import { AsyncLocalStorage } from "node:async_hooks";
import mongoose, { Schema } from "mongoose";
import { env } from "../config/env";
import { logger } from "./logger";

// Queries inside tx() pick up the transaction's session automatically.
mongoose.set("transactionAsyncLocalStorage", true);
mongoose.set("strictQuery", true);

export async function connectDb(url = env.mongoUrl, dbName?: string) {
  await mongoose.connect(url, { autoIndex: true, ...(dbName ? { dbName } : {}) });
  logger.info({ db: mongoose.connection.name }, "MongoDB connected");
}

const hooks = new AsyncLocalStorage<(() => unknown)[]>();

/**
 * Runs fn in a MongoDB transaction (retried on transient errors). Callbacks registered with
 * afterCommit() run once, only after the transaction commits: that's where jobs are enqueued
 * and sockets notified, so nothing is published for a change that rolled back.
 */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (hooks.getStore()) return fn(); // nested: join the outer transaction
  const pending: (() => unknown)[] = [];
  const result = await hooks.run(pending, () =>
    mongoose.connection.transaction(async () => {
      pending.length = 0;
      return fn();
    }),
  );
  for (const h of pending) {
    try { await h(); } catch (e) { logger.error(e, "afterCommit hook failed"); }
  }
  return result as T;
}

export function afterCommit(fn: () => unknown) {
  const store = hooks.getStore();
  if (store) store.push(fn);
  else void Promise.resolve().then(fn).catch((e) => logger.error(e, "afterCommit hook failed"));
}

const TENANT_OPS = ["find", "findOne", "countDocuments", "updateOne", "updateMany", "deleteOne", "deleteMany", "findOneAndUpdate", "findOneAndDelete", "distinct"] as const;

/**
 * Tenant guard. Every tenant-owned collection gets a required, indexed companyId, and any
 * query that doesn't filter by companyId throws instead of leaking another company's data.
 * Platform-level code opts out explicitly with .setOptions({ allTenants: true }).
 */
export const tenantKey = { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true } as const;
export function tenantPlugin(schema: Schema) {
  if (!schema.path("companyId")) schema.add({ companyId: tenantKey });
  for (const op of TENANT_OPS) {
    schema.pre(op, function () {
      if (this.getOptions().allTenants) return;
      if (!this.getFilter().companyId) throw new Error(`Tenant guard: ${(this as any).model?.modelName}.${op} without companyId`);
    });
  }
  schema.pre("aggregate", function () {
    if ((this as any)._allTenants) return;
    const first = this.pipeline()[0] as any;
    const match = first?.$match ?? first?.$geoNear?.query;
    if (!match?.companyId) throw new Error("Tenant guard: aggregate must start with $match on companyId");
  });
}

/** Marks a platform-level aggregate that intentionally spans all tenants. */
export function crossTenant<T>(agg: T): T {
  (agg as any)._allTenants = true;
  return agg;
}

export const oid = (v: string | mongoose.Types.ObjectId) => new mongoose.Types.ObjectId(String(v));
export const isOid = (v: unknown): v is string => typeof v === "string" && mongoose.isValidObjectId(v) && /^[a-f0-9]{24}$/i.test(v);

/** GeoJSON point helpers; MongoDB stores [lng, lat]. */
export const pointSchema = new Schema({ type: { type: String, enum: ["Point"], default: "Point" }, coordinates: { type: [Number], required: true } }, { _id: false });
export type LatLng = { lat: number; lng: number };
export const toPoint = (p: LatLng) => ({ type: "Point" as const, coordinates: [p.lng, p.lat] });
export const fromPoint = (p?: { coordinates: number[] } | null): LatLng | null => (p ? { lng: p.coordinates[0], lat: p.coordinates[1] } : null);
