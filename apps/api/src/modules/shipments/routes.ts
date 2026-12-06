import { Router } from "express";
import QRCode from "qrcode";
import { z } from "zod";
import { can, cid, requirePerm } from "../../core/auth";
import { forbidden } from "../../core/errors";
import { body, idParam, query, zAddress, zId, zPage } from "../../core/http";
import { idempotent } from "../../core/idempotency";
import { tx } from "../../infra/db";
import { routeHistory } from "../tracking/service";
import { Shipment, STATUSES } from "./models";
import { assign, changeAddress, createShipment, deliver, quoteBooking, reportDamage, shipmentView, zBooking, zPod } from "./service";
import { ACTIONS, loadShipment, transition, type Action } from "./workflow";

export const shipmentRoutes = Router();

/** Drivers see only their shipments, customers only their own. */
export function scopeFilter(req: Parameters<typeof cid>[0]) {
  const f: Record<string, unknown> = { companyId: cid(req) };
  if (req.ctx.customerId) f.customerId = req.ctx.customerId;
  else if (req.ctx.driverId && !can(req.ctx, "dispatch.assign") && !can(req.ctx, "warehouse.manage")) f.driverId = req.ctx.driverId;
  return f;
}

shipmentRoutes.get("/", requirePerm("shipments.read"), async (req, res) => {
  const q = query(req, zPage.extend({
    status: z.string().optional(), q: z.string().max(60).optional(), customerId: zId.optional(), driverId: zId.optional(),
    delayed: z.enum(["true"]).optional(), exceptions: z.enum(["true"]).optional(), unassigned: z.enum(["true"]).optional(), routeId: zId.optional(),
  }));
  const f = scopeFilter(req);
  if (q.status) f.status = { $in: q.status.split(",").filter((s) => (STATUSES as readonly string[]).includes(s)) };
  if (q.customerId && !req.ctx.customerId) f.customerId = q.customerId;
  if (q.driverId && !f.driverId) f.driverId = q.driverId;
  if (q.routeId) f.routeId = q.routeId;
  if (q.delayed) f.delayed = true;
  if (q.unassigned) { f.status = "approved"; f.driverId = null; }
  if (q.exceptions) f.status = { $in: ["on_hold", "failed_attempt", "returning", "damaged", "lost"] };
  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    f.$or = [{ trackingCode: rx }, { reference: rx }, { "dropoff.city": rx }, { "dropoff.line1": rx }, { "pickup.city": rx }];
  }
  const [rows, total] = await Promise.all([
    Shipment.find(f).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    Shipment.countDocuments(f),
  ]);
  res.json({ shipments: rows, total, page: q.page });
});

shipmentRoutes.post("/quote", requirePerm("shipments.create"), async (req, res) => {
  res.json(await quoteBooking(req.ctx, body(req, zBooking)));
});

/** Booking is idempotent: a retried request with the same Idempotency-Key returns the original shipment. */
shipmentRoutes.post("/", requirePerm("shipments.create"), idempotent({ required: true }), async (req, res) => {
  const s = await createShipment(req.ctx, body(req, zBooking));
  res.status(201).json(await shipmentView(req.ctx, s));
});

shipmentRoutes.get("/:id", requirePerm("shipments.read"), async (req, res) => {
  const s = await loadShipment({ ctx: req.ctx }, idParam(req));
  res.json(await shipmentView(req.ctx, s));
});

shipmentRoutes.get("/:id/history", requirePerm("tracking.read", "shipments.read"), async (req, res) => {
  const s = await loadShipment({ ctx: req.ctx }, idParam(req));
  res.json({ points: await routeHistory(cid(req), String(s._id)) });
});

/** Shipping label QR code (scanned in the warehouse and by drivers). */
shipmentRoutes.get("/:id/label.svg", requirePerm("shipments.read"), async (req, res) => {
  const s = await loadShipment({ ctx: req.ctx }, idParam(req));
  res.type("image/svg+xml").send(await QRCode.toString(s.trackingCode, { type: "svg", margin: 1, errorCorrectionLevel: "M" }));
});

const zTransition = z.object({ reason: z.string().max(500).optional(), location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(), at: z.coerce.date().optional(), nextAttemptAt: z.coerce.date().optional() });

shipmentRoutes.post("/:id/actions/:action", async (req, res) => {
  const action = req.params.action as Action;
  if (!(action in ACTIONS) || action === "deliver") throw forbidden(action === "deliver" ? "Use the proof-of-delivery endpoint" : "Unknown action");
  const b = body(req, zTransition);
  if (b.at && b.at.getTime() > Date.now() + 60_000) throw forbidden("Time can't be in the future");
  const s = await tx(async () => transition({ ctx: req.ctx }, await loadShipment({ ctx: req.ctx }, idParam(req)), action, { reason: b.reason, at: b.at, location: b.location, data: b.nextAttemptAt ? { nextAttemptAt: b.nextAttemptAt } : undefined }));
  res.json(await shipmentView(req.ctx, s));
});

shipmentRoutes.post("/:id/assign", requirePerm("dispatch.assign"), async (req, res) => {
  const b = body(req, z.object({ driverId: zId, vehicleId: zId, reason: z.string().max(300).optional(), scheduledFor: z.coerce.date().optional() }));
  const r = await assign(req.ctx, idParam(req), b);
  res.json({ shipment: await shipmentView(req.ctx, r.shipment), warnings: r.warnings });
});

shipmentRoutes.post("/:id/deliver", requirePerm("shipments.update_status"), idempotent(), async (req, res) => {
  const s = await deliver(req.ctx, idParam(req), body(req, zPod));
  res.json(await shipmentView(req.ctx, s));
});

shipmentRoutes.post("/:id/address", async (req, res) => {
  const b = body(req, z.object({ dropoff: zAddress, reason: z.string().min(2).max(300) }));
  const s = await changeAddress(req.ctx, idParam(req), b.dropoff, b.reason);
  res.json(await shipmentView(req.ctx, s));
});

shipmentRoutes.post("/:id/damage", async (req, res) => {
  const b = body(req, z.object({ severity: z.enum(["minor", "major", "total"]), description: z.string().min(3).max(500), photo: z.string().max(7_000_000).optional() }));
  const s = await reportDamage(req.ctx, idParam(req), b);
  res.json(await shipmentView(req.ctx, s));
});
