import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, can, cid, requirePerm } from "../../core/auth";
import { badRequest, forbidden, notFound, unprocessable } from "../../core/errors";
import { body, idParam, zId } from "../../core/http";
import { IdempotencyKey } from "../../core/idempotency";
import { oid, tx } from "../../infra/db";
import { putFile } from "../../infra/storage";
import { Vehicle } from "../fleet/models";
import { Route, RouteStop } from "../routing/models";
import { ACTIVE, Shipment } from "../shipments/models";
import { deliver, shipmentView, zPod } from "../shipments/service";
import { loadShipment, transition, type Action } from "../shipments/workflow";
import { ingest } from "../tracking/service";
import { zPoints } from "../tracking/routes";
import { Expense } from "../billing/models";
import { reportBreakdown } from "../shipments/service";
import { Driver, DriverAssignment, DriverLicense, DriverShift, LICENSE_CLASSES } from "./models";

export const driverRoutes = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

driverRoutes.get("/", requirePerm("drivers.read", "dispatch.assign"), async (req, res) => {
  const companyId = cid(req), now = new Date();
  const [drivers, licences, shifts, loads] = await Promise.all([
    Driver.find({ companyId }).sort({ name: 1 }),
    DriverLicense.find({ companyId }),
    DriverShift.find({ companyId, end: { $gte: now }, start: { $lte: new Date(now.getTime() + 24 * 3600_000) }, status: { $in: ["planned", "active"] } }).sort({ start: 1 }),
    Shipment.aggregate([{ $match: { companyId: oid(companyId), driverId: { $ne: null }, status: { $in: ["assigned", ...ACTIVE] } } }, { $group: { _id: "$driverId", n: { $sum: 1 } } }]),
  ]);
  res.json({ drivers: drivers.map((d) => {
    const ls = licences.filter((l) => String(l.driverId) === String(d._id));
    const valid = ls.filter((l) => l.expiresAt > now);
    const shift = shifts.find((s) => String(s.driverId) === String(d._id));
    return { ...d.toJSON(), licenceClasses: [...new Set(valid.flatMap((l) => l.classes))], licenceExpiresAt: valid.map((l) => l.expiresAt).sort()[0] ?? null, licenceValid: valid.length > 0, shift: shift ?? null, onShift: Boolean(shift && shift.start <= now), activeShipments: loads.find((x) => String(x._id) === String(d._id))?.n ?? 0 };
  }) });
});

const zDriver = z.object({ name: z.string().min(2).max(100), phone: z.string().max(40).optional(), email: z.string().email().optional(), employeeNo: z.string().max(30).optional(), status: z.enum(["active", "on_leave", "suspended", "terminated"]).optional(), homeWarehouseId: zId.optional(), hiredAt: z.coerce.date().optional() });
driverRoutes.post("/", requirePerm("drivers.manage"), async (req, res) => {
  const b = body(req, zDriver);
  const d = await tx(async () => {
    const [d] = await Driver.create([{ companyId: cid(req), ...b }]);
    await audit(cid(req), actor(req.ctx), "driver.created", { type: "driver", id: d._id }, { name: b.name });
    return d;
  });
  res.status(201).json(d);
});
driverRoutes.patch("/:id", requirePerm("drivers.manage"), async (req, res) => {
  const b = body(req, zDriver.partial());
  const d = await Driver.findOneAndUpdate({ companyId: cid(req), _id: idParam(req) }, b, { new: true });
  if (!d) throw notFound("Driver");
  await tx(() => audit(cid(req), actor(req.ctx), "driver.updated", { type: "driver", id: d._id }, b));
  res.json(d);
});

driverRoutes.get("/:id", requirePerm("drivers.read"), async (req, res) => {
  const companyId = cid(req), id = idParam(req);
  const d = await Driver.findOne({ companyId, _id: id });
  if (!d) throw notFound("Driver");
  const [licences, shifts, assignments] = await Promise.all([
    DriverLicense.find({ companyId, driverId: id }).sort({ expiresAt: -1 }),
    DriverShift.find({ companyId, driverId: id, start: { $gte: new Date(Date.now() - 14 * 864e5) } }).sort({ start: -1 }).limit(60),
    DriverAssignment.find({ companyId, driverId: id }).sort({ createdAt: -1 }).limit(50),
  ]);
  const ships = await Shipment.find({ companyId, _id: { $in: assignments.map((a) => a.shipmentId) } }, { trackingCode: 1, status: 1, dropoff: 1 });
  res.json({ driver: d, licences, shifts, assignments: assignments.map((a) => ({ ...a.toJSON(), shipment: ships.find((s) => String(s._id) === String(a.shipmentId)) })) });
});

driverRoutes.post("/:id/licences", requirePerm("drivers.manage"), upload.single("file"), async (req, res) => {
  const raw = { ...req.body, classes: typeof req.body.classes === "string" ? req.body.classes.split(",") : req.body.classes };
  const b = body({ body: raw } as any, z.object({ number: z.string().min(3).max(40), classes: z.array(z.enum(LICENSE_CLASSES)).min(1), country: z.string().length(2).default("DE"), issuedAt: z.coerce.date().optional(), expiresAt: z.coerce.date(), verified: z.coerce.boolean().default(false) }));
  const companyId = cid(req), driverId = idParam(req);
  if (!(await Driver.exists({ companyId, _id: driverId }))) throw notFound("Driver");
  if (req.file && !["application/pdf", "image/png", "image/jpeg", "image/webp"].includes(req.file.mimetype)) throw badRequest("Upload a PDF or an image");
  const fileKey = req.file ? await putFile(companyId, "licences", req.file.buffer, req.file.mimetype) : undefined;
  const [l] = await DriverLicense.create([{ companyId, driverId, ...b, fileKey }]);
  res.status(201).json(l);
});

// Shifts
driverRoutes.get("/shifts/range", requirePerm("drivers.read", "shifts.manage"), async (req, res) => {
  const from = new Date(String(req.query.from ?? new Date(Date.now() - 864e5).toISOString())), to = new Date(String(req.query.to ?? new Date(Date.now() + 7 * 864e5).toISOString()));
  res.json({ shifts: await DriverShift.find({ companyId: cid(req), start: { $lt: to }, end: { $gt: from } }).sort({ start: 1 }) });
});
driverRoutes.post("/:id/shifts", requirePerm("shifts.manage"), async (req, res) => {
  const b = body(req, z.object({ start: z.coerce.date(), end: z.coerce.date(), vehicleId: zId.optional(), notes: z.string().max(200).optional() }));
  if (b.end <= b.start) throw badRequest("Shift must end after it starts");
  if (b.end.getTime() - b.start.getTime() > 14 * 3600_000) throw unprocessable("Shifts can be at most 14 hours", "too_long");
  const companyId = cid(req), driverId = idParam(req);
  const overlap = await DriverShift.exists({ companyId, driverId, status: { $in: ["planned", "active"] }, start: { $lt: b.end }, end: { $gt: b.start } });
  if (overlap) throw unprocessable("Overlaps another shift for this driver", "overlap");
  const [s] = await DriverShift.create([{ companyId, driverId, ...b }]);
  res.status(201).json(s);
});
driverRoutes.delete("/shifts/:id", requirePerm("shifts.manage"), async (req, res) => {
  const s = await DriverShift.findOneAndUpdate({ companyId: cid(req), _id: idParam(req), status: "planned" }, { status: "cancelled" }, { new: true });
  if (!s) throw unprocessable("Only planned shifts can be cancelled", "invalid_state");
  res.json(s);
});

// ---------- Driver app ----------
export const meRoutes = Router();
meRoutes.use((req, _res, next) => {
  if (!req.ctx.driverId) throw forbidden("This is for driver accounts");
  next();
});

/** Everything the driver app needs for the day: shift, assignments in route order, vehicle. */
meRoutes.get("/today", async (req, res) => {
  const companyId = cid(req), driverId = req.ctx.driverId!;
  const now = new Date(), dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const [shift, shipments, routes] = await Promise.all([
    DriverShift.findOne({ companyId, driverId, end: { $gte: now }, status: { $in: ["planned", "active"] } }).sort({ start: 1 }),
    Shipment.find({ companyId, driverId, status: { $in: ["assigned", ...ACTIVE] } }).sort({ createdAt: 1 }),
    Route.find({ companyId, driverId, status: { $in: ["planned", "in_progress"] } }).sort({ departAt: 1 }),
  ]);
  const stops = await RouteStop.find({ companyId, routeId: { $in: routes.map((r) => r._id) } }).sort({ sequence: 1 });
  const vehicleId = shipments.find((s) => s.vehicleId)?.vehicleId;
  const vehicle = vehicleId ? await Vehicle.findOne({ companyId, _id: vehicleId }, { plate: 1, type: 1, make: 1, model: 1, status: 1, odometerKm: 1 }) : null;
  const order = new Map(stops.filter((s) => s.kind === "delivery").map((s) => [String(s.shipmentId), s.sequence]));
  const views = await Promise.all(shipments.sort((a, b) => (order.get(String(a._id)) ?? 999) - (order.get(String(b._id)) ?? 999)).map((s) => shipmentView(req.ctx, s)));
  res.json({ shift, vehicle, routes, stops, shipments: views, serverTime: now });
});

meRoutes.post("/shift/:step", async (req, res) => {
  const companyId = cid(req), driverId = req.ctx.driverId!;
  if (req.params.step === "clock-in") {
    const s = await DriverShift.findOne({ companyId, driverId, status: "planned", start: { $lte: new Date(Date.now() + 2 * 3600_000) }, end: { $gte: new Date() } }).sort({ start: 1 });
    if (!s) throw unprocessable("No shift is planned now", "no_shift");
    s.status = "active"; s.clockInAt = new Date();
    await s.save();
    return res.json(s);
  }
  if (req.params.step === "clock-out") {
    const s = await DriverShift.findOne({ companyId, driverId, status: "active" });
    if (!s) throw unprocessable("You're not clocked in", "not_clocked_in");
    s.status = "completed"; s.clockOutAt = new Date();
    await s.save();
    return res.json(s);
  }
  throw notFound("Action");
});

/**
 * Offline sync. The app queues actions while offline and replays them in order when it's back.
 * Each action carries a client-generated id: an action already applied returns its stored
 * result instead of running again, so a sync interrupted halfway can simply be retried.
 * Status changes keep the device time; actions that are no longer valid (say the shipment was
 * reassigned meanwhile) come back as conflicts for the app to show.
 */
const zSyncAction = z.discriminatedUnion("type", [
  z.object({ id: z.string().min(8).max(64), type: z.literal("status"), shipmentId: zId, action: z.string(), reason: z.string().max(500).optional(), at: z.coerce.date(), location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional() }),
  z.object({ id: z.string().min(8).max(64), type: z.literal("deliver"), shipmentId: zId, pod: zPod }),
  z.object({ id: z.string().min(8).max(64), type: z.literal("locations"), points: zPoints }),
  z.object({ id: z.string().min(8).max(64), type: z.literal("expense"), category: z.enum(["fuel", "toll", "parking", "meals", "lodging", "repairs", "other"]), amount: z.number().positive().max(10_000), description: z.string().max(300).optional(), shipmentId: zId.optional(), at: z.coerce.date(), receipt: z.string().max(7_000_000).optional() }),
  z.object({ id: z.string().min(8).max(64), type: z.literal("breakdown"), vehicleId: zId, description: z.string().min(3).max(500), location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional() }),
]);
const DRIVER_ACTIONS: Action[] = ["accept", "decline", "pickup", "depart", "out_for_delivery", "fail_attempt", "hold", "returned", "damaged"];

meRoutes.post("/sync", async (req, res) => {
  const b = body(req, z.object({ actions: z.array(z.unknown()).max(500) }));
  const companyId = cid(req);
  const results: { id: string; ok: boolean; replayed?: boolean; code?: string; error?: string }[] = [];
  for (const raw of b.actions) {
    const parsed = zSyncAction.safeParse(raw);
    const id = String((raw as any)?.id ?? "");
    if (!parsed.success) { results.push({ id, ok: false, code: "invalid", error: parsed.error.issues[0].message }); continue; }
    const a = parsed.data;
    const scope = `${companyId}:${req.ctx.userId}:driver-sync`;
    const prev = await IdempotencyKey.findOne({ scope, key: a.id });
    if (prev?.status === "done") { results.push({ ...(prev.response?.body as any), replayed: true }); continue; }
    try {
      if (a.type === "status") {
        if (!DRIVER_ACTIONS.includes(a.action as Action)) throw unprocessable("Not a driver action", "invalid_action");
        await tx(async () => transition({ ctx: req.ctx }, await loadShipment({ ctx: req.ctx }, a.shipmentId), a.action as Action, { reason: a.reason, at: a.at > new Date() ? new Date() : a.at, location: a.location, data: { offline: true } }));
      } else if (a.type === "deliver") await deliver(req.ctx, a.shipmentId, a.pod);
      else if (a.type === "locations") await ingest(companyId, req.ctx.driverId!, a.points, "offline_sync", req.ctx);
      else if (a.type === "expense") {
        let receiptKey: string | undefined;
        if (a.receipt) {
          const { decodeDataUrl } = await import("../../infra/storage");
          const d = decodeDataUrl(a.receipt);
          if (d) receiptKey = await putFile(companyId, "receipts", d.body, d.contentType);
        }
        await Expense.create([{ companyId, driverId: req.ctx.driverId, category: a.category, amount: a.amount, description: a.description, shipmentId: a.shipmentId, incurredAt: a.at, receiptKey, submittedBy: { userId: req.ctx.userId, name: req.ctx.name } }]);
      } else if (a.type === "breakdown") await reportBreakdown(req.ctx, a.vehicleId, { description: a.description, location: a.location });
      const result = { id: a.id, ok: true };
      await IdempotencyKey.updateOne({ scope, key: a.id }, { status: "done", response: { code: 200, body: result } }, { upsert: true });
      results.push(result);
    } catch (e: any) {
      const result = { id: a.id, ok: false, code: e?.code && typeof e.code === "string" ? e.code : "error", error: e?.message ?? "Failed" };
      // Business conflicts are final (retrying won't help); unexpected errors are left retryable.
      if (e?.status && e.status < 500) await IdempotencyKey.updateOne({ scope, key: a.id }, { status: "done", response: { code: 200, body: result } }, { upsert: true });
      results.push(result);
    }
  }
  res.json({ results, serverTime: new Date() });
});

meRoutes.get("/shipments/:id", async (req, res) => {
  res.json(await shipmentView(req.ctx, await loadShipment({ ctx: req.ctx }, idParam(req))));
});

meRoutes.get("/expenses", async (req, res) => {
  res.json({ expenses: await Expense.find({ companyId: cid(req), driverId: req.ctx.driverId }).sort({ incurredAt: -1 }).limit(100) });
});

export { can };
