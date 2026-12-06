import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import pinoHttp from "pino-http";
import { env } from "./config/env";
import { authenticate, can, requireCompany } from "./core/auth";
import { HttpError } from "./core/errors";
import { logger } from "./infra/logger";
import { redis } from "./infra/redis";
import { setShipmentAccess } from "./infra/socket";
import { captureError } from "./infra/telemetry";
import { analyticsRoutes } from "./modules/analytics/routes";
import { billingRoutes } from "./modules/billing/routes";
import { accountRoutes, customerRoutes } from "./modules/customers/routes";
import { driverRoutes, meRoutes } from "./modules/drivers/routes";
import { fleetRoutes } from "./modules/fleet/routes";
import { adminRoutes, authRoutes, platformRoutes } from "./modules/identity/routes";
import { routingRoutes } from "./modules/routing/routes";
import { Shipment, ShipmentEvent, ShipmentTracking } from "./modules/shipments/models";
import { shipmentRoutes } from "./modules/shipments/routes";
import { systemRoutes } from "./modules/system/routes";
import { trackingRoutes } from "./modules/tracking/routes";
import { warehouseRoutes } from "./modules/warehouse/routes";
import { Company } from "./modules/identity/models";
import { isOid } from "./infra/db";

/** Small fixed-window limiter for login attempts (per IP and email). */
const attempts = new Map<string, { n: number; reset: number }>();
function loginLimiter(req: Request, _res: Response, next: NextFunction) {
  const key = `${req.ip}|${String(req.body?.email ?? "").toLowerCase()}`;
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < now) attempts.set(key, { n: 1, reset: now + 60_000 });
  else if (++a.n > 10) throw new HttpError(429, "Too many sign-in attempts. Try again in a minute.", "rate_limited");
  if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
  next();
}

setShipmentAccess(async (ctx, id) => {
  if (!ctx.companyId || !isOid(id)) return false;
  const s = await Shipment.findOne({ companyId: ctx.companyId, _id: id }, { customerId: 1, driverId: 1 });
  if (!s) return false;
  if (ctx.customerId) return String(s.customerId) === ctx.customerId;
  if (can(ctx, "tracking.read")) return true;
  return Boolean(ctx.driverId && String(s.driverId) === ctx.driverId);
});

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use(cors({ origin: env.webOrigin, credentials: true }));
  app.use(express.json({ limit: "15mb" }));
  app.use(cookieParser());
  if (!env.isTest) app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/api/health" || req.url === "/api/tracking/locations" } }));

  app.get("/api/health", async (_req, res) => {
    const mongo = mongoose.connection.readyState === 1;
    const r = redis();
    const redisOk = r ? (await r.ping().catch(() => null)) === "PONG" : null;
    res.status(mongo && redisOk !== false ? 200 : 503).json({ ok: mongo && redisOk !== false, mongo, redis: redisOk, queue: env.queueMode });
  });

  /** Public tracking page: status and history only, no names, addresses or prices. */
  app.get("/api/public/track/:code", async (req, res) => {
    const s = await Shipment.findOne({ trackingCode: String(req.params.code).toUpperCase() }).setOptions({ allTenants: true });
    if (!s) throw new HttpError(404, "No shipment with that tracking code", "not_found");
    const [company, events, tracking] = await Promise.all([
      Company.findById(s.companyId, { name: 1 }),
      ShipmentEvent.find({ companyId: s.companyId, shipmentId: s._id, type: { $in: ["status", "exception", "delay", "arrival"] } }, { type: 1, to: 1, at: 1 }).sort({ at: 1 }),
      ShipmentTracking.findOne({ companyId: s.companyId, shipmentId: s._id }, { eta: 1, active: 1 }),
    ]);
    res.json({ trackingCode: s.trackingCode, carrier: company?.name, status: s.status, serviceLevel: s.serviceLevel, from: s.pickup?.city, to: s.dropoff?.city, promisedBy: s.promisedBy, eta: tracking?.active ? tracking.eta : null, delayed: s.delayed, deliveredAt: s.deliveredAt, events: events.map((e) => ({ type: e.type, status: e.to, at: e.at })) });
  });

  app.use("/api/auth/login", loginLimiter);
  app.use("/api/auth", authRoutes);
  app.use("/api/platform", authenticate, platformRoutes);
  const tenant = [authenticate, requireCompany];
  app.use("/api/admin", ...tenant, adminRoutes);
  app.use("/api/shipments", ...tenant, shipmentRoutes);
  app.use("/api/tracking", ...tenant, trackingRoutes);
  app.use("/api/fleet", ...tenant, fleetRoutes);
  app.use("/api/drivers", ...tenant, driverRoutes);
  app.use("/api/me", ...tenant, meRoutes);
  app.use("/api/customers", ...tenant, customerRoutes);
  app.use("/api/account", ...tenant, accountRoutes);
  app.use("/api/warehouses", ...tenant, warehouseRoutes);
  app.use("/api/routes", ...tenant, routingRoutes);
  app.use("/api/billing", ...tenant, billingRoutes);
  app.use("/api/system", ...tenant, systemRoutes);
  app.use("/api/analytics", ...tenant, analyticsRoutes);
  app.use("/api", (_req, _res) => { throw new HttpError(404, "Not found", "not_found"); });

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
    if (err instanceof mongoose.Error.VersionError) return res.status(409).json({ error: "Someone else updated this shipment at the same time. Reload and try again.", code: "concurrent_update" });
    if (err instanceof mongoose.Error.ValidationError) return res.status(400).json({ error: Object.values(err.errors)[0]?.message ?? "Invalid data", code: "validation" });
    if (err instanceof mongoose.Error.CastError) return res.status(400).json({ error: `Invalid ${err.path}`, code: "bad_request" });
    if (err?.code === 11000) return res.status(409).json({ error: "That already exists", code: "duplicate" });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request too large", code: "too_large" });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON", code: "bad_request" });
    if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "File too large (10 MB max)", code: "too_large" });
    logger.error({ err, url: req.url }, "unhandled error");
    void captureError(err);
    res.status(500).json({ error: "Something went wrong", code: "internal" });
  });
  return app;
}
