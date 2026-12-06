import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, can, cid, requirePerm } from "../../core/auth";
import { badRequest, forbidden, notFound, unprocessable } from "../../core/errors";
import { body, idParam, money, zId, zLatLng } from "../../core/http";
import { oid, tx } from "../../infra/db";
import { putFile } from "../../infra/storage";
import { reportBreakdown } from "../shipments/service";
import { vehicleAvailability } from "./allocation";
import { FuelRecord, VEHICLE_TYPES, Vehicle, VehicleDocument, VehicleMaintenance } from "./models";

export const fleetRoutes = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const ALLOWED = ["application/pdf", "image/png", "image/jpeg", "image/webp"];

fleetRoutes.get("/vehicles", requirePerm("fleet.read", "dispatch.assign"), async (req, res) => {
  res.json({ vehicles: await vehicleAvailability(cid(req)) });
});

const zVehicle = z.object({
  plate: z.string().min(2).max(15), vin: z.string().max(20).optional(), make: z.string().max(40).optional(), model: z.string().max(40).optional(), year: z.number().int().min(1990).max(2100).optional(),
  type: z.enum(Object.keys(VEHICLE_TYPES) as [string, ...string[]]), capacityKg: z.number().positive().max(60_000), capacityM3: z.number().min(0).max(200).default(0),
  fuelType: z.enum(["diesel", "petrol", "electric", "hybrid"]).default("diesel"), consumptionPer100: z.number().positive().max(100).default(10), odometerKm: z.number().min(0).default(0),
  homeWarehouseId: zId.optional(), status: z.enum(["available", "maintenance", "out_of_service", "retired"]).optional(),
});
fleetRoutes.post("/vehicles", requirePerm("fleet.manage"), async (req, res) => {
  const b = body(req, zVehicle);
  const v = await tx(async () => {
    const [v] = await Vehicle.create([{ companyId: cid(req), ...b }]);
    await audit(cid(req), actor(req.ctx), "vehicle.registered", { type: "vehicle", id: v._id }, { plate: v.plate });
    return v;
  });
  res.status(201).json(v);
});

fleetRoutes.get("/vehicles/:id", requirePerm("fleet.read", "dispatch.assign"), async (req, res) => {
  const companyId = cid(req), id = idParam(req);
  const v = await Vehicle.findOne({ companyId, _id: id });
  if (!v) throw notFound("Vehicle");
  const [documents, maintenance, fuel] = await Promise.all([
    VehicleDocument.find({ companyId, vehicleId: id }).sort({ expiresAt: 1 }),
    VehicleMaintenance.find({ companyId, vehicleId: id }).sort({ createdAt: -1 }).limit(50),
    FuelRecord.find({ companyId, vehicleId: id }).sort({ at: -1 }).limit(50),
  ]);
  res.json({ vehicle: v, documents, maintenance, fuel: withConsumption(fuel) });
});

fleetRoutes.patch("/vehicles/:id", requirePerm("fleet.manage"), async (req, res) => {
  const b = body(req, zVehicle.partial());
  const v = await tx(async () => {
    const v = await Vehicle.findOne({ companyId: cid(req), _id: idParam(req) });
    if (!v) throw notFound("Vehicle");
    if (b.status && v.status === "in_use") throw unprocessable("The vehicle is on a delivery; reassign its shipments first", "in_use");
    Object.assign(v, b);
    await v.save();
    await audit(cid(req), actor(req.ctx), "vehicle.updated", { type: "vehicle", id: v._id }, b);
    return v;
  });
  res.json(v);
});

/** Breakdown on the road (driver or fleet manager): see reportBreakdown for what follows. */
fleetRoutes.post("/vehicles/:id/breakdown", async (req, res) => {
  if (!can(req.ctx, "fleet.manage") && !can(req.ctx, "shipments.update_status")) throw forbidden();
  const b = body(req, z.object({ description: z.string().min(3).max(500), location: zLatLng.nullable().optional() }));
  res.json(await reportBreakdown(req.ctx, idParam(req), b));
});

// Documents (registration, insurance, inspection...) with optional file upload.
fleetRoutes.post("/vehicles/:id/documents", requirePerm("fleet.manage"), upload.single("file"), async (req, res) => {
  const b = body(req, z.object({ type: z.enum(["registration", "insurance", "inspection", "emissions", "permit", "other"]), number: z.string().max(60).optional(), issuedAt: z.coerce.date().optional(), expiresAt: z.coerce.date().optional(), notes: z.string().max(300).optional() }));
  const companyId = cid(req), vehicleId = idParam(req);
  if (!(await Vehicle.exists({ companyId, _id: vehicleId }))) throw notFound("Vehicle");
  if (req.file && !ALLOWED.includes(req.file.mimetype)) throw badRequest("Upload a PDF or an image");
  const fileKey = req.file ? await putFile(companyId, "vehicle-documents", req.file.buffer, req.file.mimetype) : undefined;
  const d = await tx(async () => {
    const [d] = await VehicleDocument.create([{ companyId, vehicleId, ...b, fileKey }]);
    await audit(companyId, actor(req.ctx), "vehicle.document_added", { type: "vehicle", id: vehicleId }, { type: b.type, expiresAt: b.expiresAt });
    return d;
  });
  res.status(201).json(d);
});
fleetRoutes.delete("/documents/:id", requirePerm("fleet.manage"), async (req, res) => {
  const r = await VehicleDocument.deleteOne({ companyId: cid(req), _id: idParam(req) });
  if (!r.deletedCount) throw notFound("Document");
  res.json({ ok: true });
});

/** Documents and licences expiring in the next N days. */
fleetRoutes.get("/expiring", requirePerm("fleet.read"), async (req, res) => {
  const until = new Date(Date.now() + Number(req.query.days ?? 30) * 864e5);
  const docs = await VehicleDocument.find({ companyId: cid(req), expiresAt: { $lte: until } }).sort({ expiresAt: 1 });
  const vehicles = await Vehicle.find({ companyId: cid(req), _id: { $in: docs.map((d) => d.vehicleId) } }, { plate: 1 });
  res.json({ documents: docs.map((d) => ({ ...d.toJSON(), plate: vehicles.find((v) => String(v._id) === String(d.vehicleId))?.plate })) });
});

// Maintenance
fleetRoutes.get("/maintenance", requirePerm("fleet.read"), async (req, res) => {
  const companyId = cid(req);
  const rows = await VehicleMaintenance.find({ companyId, ...(req.query.status ? { status: String(req.query.status) } : {}) }).sort({ status: 1, dueDate: 1 }).limit(300);
  const vehicles = await Vehicle.find({ companyId }, { plate: 1, odometerKm: 1 });
  res.json({ maintenance: rows.map((m) => {
    const v = vehicles.find((x) => String(x._id) === String(m.vehicleId));
    const overdue = m.status === "scheduled" && ((m.dueDate && m.dueDate < new Date()) || (m.dueOdometerKm && v && v.odometerKm >= m.dueOdometerKm));
    return { ...m.toJSON(), plate: v?.plate, odometerKm: v?.odometerKm, overdue: Boolean(overdue) };
  }) });
});
fleetRoutes.post("/maintenance", requirePerm("fleet.manage"), async (req, res) => {
  const b = body(req, z.object({ vehicleId: zId, kind: z.enum(["service", "inspection", "tyres", "repair"]), description: z.string().max(500).optional(), dueDate: z.coerce.date().optional(), dueOdometerKm: z.number().min(0).optional(), vendor: z.string().max(80).optional() }));
  if (!b.dueDate && !b.dueOdometerKm) throw badRequest("Give a due date or a due odometer reading");
  if (!(await Vehicle.exists({ companyId: cid(req), _id: b.vehicleId }))) throw notFound("Vehicle");
  const [m] = await VehicleMaintenance.create([{ companyId: cid(req), ...b }]);
  res.status(201).json(m);
});
fleetRoutes.post("/maintenance/:id/:step", requirePerm("fleet.manage"), async (req, res) => {
  const step = String(req.params.step);
  if (!["start", "complete", "cancel"].includes(step)) throw notFound("Action");
  const b = body(req, z.object({ cost: z.number().min(0).optional(), odometerKm: z.number().min(0).optional(), notes: z.string().max(500).optional() }));
  const companyId = cid(req);
  const m = await tx(async () => {
    const m = await VehicleMaintenance.findOne({ companyId, _id: idParam(req) });
    if (!m) throw notFound("Maintenance");
    const v = await Vehicle.findOne({ companyId, _id: m.vehicleId });
    if (step === "start") {
      if (m.status !== "scheduled") throw unprocessable("Only scheduled work can be started", "invalid_state");
      if (v?.status === "in_use") throw unprocessable("The vehicle is on a delivery", "in_use");
      m.status = "in_progress"; m.startedAt = new Date();
      await Vehicle.updateOne({ companyId, _id: m.vehicleId }, { status: "maintenance" });
    } else if (step === "complete") {
      if (!["scheduled", "in_progress"].includes(m.status)) throw unprocessable("Already closed", "invalid_state");
      m.status = "completed"; m.completedAt = new Date(); m.cost = b.cost ?? m.cost;
      if (b.notes) m.description = `${m.description ?? ""}\n${b.notes}`.trim();
      const stillOpen = await VehicleMaintenance.exists({ companyId, vehicleId: m.vehicleId, status: "in_progress", _id: { $ne: m._id } });
      if (!stillOpen && v && ["maintenance", "out_of_service"].includes(v.status)) await Vehicle.updateOne({ companyId, _id: v._id }, { status: "available", ...(b.odometerKm ? { odometerKm: b.odometerKm } : {}) });
    } else {
      m.status = "cancelled";
    }
    await m.save();
    await audit(companyId, actor(req.ctx), `maintenance.${step}`, { type: "vehicle", id: m.vehicleId }, { kind: m.kind, cost: m.cost });
    return m;
  });
  res.json(m);
});

// Fuel
function withConsumption(rows: InstanceType<typeof FuelRecord>[]) {
  // Consumption between consecutive full-tank fills: litres since the previous fill / km driven.
  const asc = [...rows].sort((a, b) => a.odometerKm - b.odometerKm);
  const per = new Map<string, number>();
  for (let i = 1; i < asc.length; i++) {
    const km = asc[i].odometerKm - asc[i - 1].odometerKm;
    if (asc[i].fullTank && km > 0) per.set(String(asc[i]._id), Math.round((asc[i].liters / km) * 1000) / 10);
  }
  return rows.map((r) => ({ ...r.toJSON(), litersPer100: per.get(String(r._id)) ?? null }));
}
fleetRoutes.get("/fuel", requirePerm("fleet.read"), async (req, res) => {
  const companyId = cid(req);
  const rows = await FuelRecord.find({ companyId, ...(req.query.vehicleId ? { vehicleId: String(req.query.vehicleId) } : {}) }).sort({ at: -1 }).limit(300);
  const vehicles = await Vehicle.find({ companyId }, { plate: 1 });
  res.json({ fuel: withConsumption(rows).map((r) => ({ ...r, plate: vehicles.find((v) => String(v._id) === String(r.vehicleId))?.plate })) });
});
fleetRoutes.post("/fuel", requirePerm("fuel.record"), async (req, res) => {
  const b = body(req, z.object({ vehicleId: zId, liters: z.number().positive().max(2000), pricePerLiter: z.number().positive().max(10), odometerKm: z.number().min(0), station: z.string().max(80).optional(), fullTank: z.boolean().default(true), at: z.coerce.date().optional() }));
  const companyId = cid(req);
  const v = await Vehicle.findOne({ companyId, _id: b.vehicleId });
  if (!v) throw notFound("Vehicle");
  const last = await FuelRecord.findOne({ companyId, vehicleId: v._id }).sort({ odometerKm: -1 });
  if (last && b.odometerKm < last.odometerKm) throw unprocessable(`Odometer reading is lower than the last fill (${last.odometerKm} km)`, "odometer");
  const r = await tx(async () => {
    const [r] = await FuelRecord.create([{ companyId, ...b, driverId: req.ctx.driverId ?? undefined, total: money(b.liters * b.pricePerLiter) }]);
    if (b.odometerKm > v.odometerKm) await Vehicle.updateOne({ companyId, _id: v._id }, { odometerKm: b.odometerKm });
    return r;
  });
  res.status(201).json(r);
});

/** Per-vehicle performance over a period: km, fuel, cost per km, consumption vs. expected, maintenance cost, deliveries. */
fleetRoutes.get("/report", requirePerm("fleet.read", "analytics.read"), async (req, res) => {
  const companyId = cid(req), cOid = oid(companyId);
  const days = Math.min(Number(req.query.days ?? 30), 365), since = new Date(Date.now() - days * 864e5);
  const [vehicles, fuel, maint, deliveries, activeDays] = await Promise.all([
    Vehicle.find({ companyId, status: { $ne: "retired" } }),
    FuelRecord.aggregate([{ $match: { companyId: cOid, at: { $gte: since } } }, { $group: { _id: "$vehicleId", liters: { $sum: "$liters" }, cost: { $sum: "$total" }, minOdo: { $min: "$odometerKm" }, maxOdo: { $max: "$odometerKm" } } }]),
    VehicleMaintenance.aggregate([{ $match: { companyId: cOid, status: "completed", completedAt: { $gte: since } } }, { $group: { _id: "$vehicleId", cost: { $sum: "$cost" }, count: { $sum: 1 }, breakdowns: { $sum: { $cond: [{ $eq: ["$kind", "breakdown"] }, 1, 0] } } } }]),
    (await import("../shipments/models")).Shipment.aggregate([{ $match: { companyId: cOid, status: "delivered", deliveredAt: { $gte: since } } }, { $group: { _id: "$vehicleId", n: { $sum: 1 }, km: { $sum: "$distanceKm" }, revenue: { $sum: "$price.net" } } }]),
    (await import("../tracking/models")).GpsLocation.aggregate([{ $match: { companyId: cOid, recordedAt: { $gte: since } } }, { $group: { _id: { v: "$vehicleId", d: { $dateToString: { format: "%Y-%m-%d", date: "$recordedAt" } } } } }, { $group: { _id: "$_id.v", days: { $sum: 1 } } }]),
  ]);
  const f = (rows: any[], id: unknown) => rows.find((r) => String(r._id) === String(id));
  res.json({ days, vehicles: vehicles.map((v) => {
    const fu = f(fuel, v._id), m = f(maint, v._id), d = f(deliveries, v._id), a = f(activeDays, v._id);
    const km = fu && fu.maxOdo > fu.minOdo ? fu.maxOdo - fu.minOdo : d?.km ?? 0;
    return {
      id: v._id, plate: v.plate, type: v.type, status: v.status, expectedPer100: v.consumptionPer100,
      km: Math.round(km), fuelLiters: money(fu?.liters ?? 0), fuelCost: money(fu?.cost ?? 0), actualPer100: km > 0 && fu ? Math.round((fu.liters / km) * 1000) / 10 : null,
      costPerKm: km > 0 ? money(((fu?.cost ?? 0) + (m?.cost ?? 0)) / km) : null, maintenanceCost: money(m?.cost ?? 0), breakdowns: m?.breakdowns ?? 0,
      deliveries: d?.n ?? 0, revenue: money(d?.revenue ?? 0), utilisation: Math.round(((a?.days ?? 0) / days) * 100),
    };
  }) });
});
