import { Router } from "express";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, cid, requirePerm } from "../../core/auth";
import { badRequest, forbidden, notFound } from "../../core/errors";
import { body, idParam, zId, zLatLng } from "../../core/http";
import { fromPoint, toPoint, tx } from "../../infra/db";
import { Driver } from "../drivers/models";
import { Vehicle } from "../fleet/models";
import { ShipmentTracking } from "../shipments/models";
import { Geofence, GpsLocation } from "./models";
import { circlePolygon, ingest } from "./service";

export const trackingRoutes = Router();

export const zPoints = z.array(z.object({ lat: z.number(), lng: z.number(), speedKmh: z.number().min(0).max(250).optional(), heading: z.number().min(0).max(360).optional(), accuracyM: z.number().min(0).optional(), recordedAt: z.coerce.date().optional() })).min(1).max(1000);

/** Driver devices post location here (or through Socket.IO-free batches when back online). */
trackingRoutes.post("/locations", requirePerm("tracking.write"), async (req, res) => {
  const b = body(req, z.object({ points: zPoints }));
  if (!req.ctx.driverId) throw forbidden("Only driver accounts send locations");
  res.json(await ingest(cid(req), req.ctx.driverId, b.points, "device", req.ctx));
});

/** Live fleet map: every vehicle's last position and what it's carrying. */
trackingRoutes.get("/live", requirePerm("tracking.read"), async (req, res) => {
  if (req.ctx.customerId) throw forbidden();
  const companyId = cid(req);
  const [vehicles, trackings, drivers] = await Promise.all([
    Vehicle.find({ companyId, lastLocation: { $exists: true } }, { plate: 1, type: 1, status: 1, lastLocation: 1, lastLocationAt: 1, currentDriverId: 1 }),
    ShipmentTracking.find({ companyId, active: true }),
    Driver.find({ companyId }, { name: 1 }),
  ]);
  res.json({
    vehicles: vehicles.map((v) => ({ id: v._id, plate: v.plate, type: v.type, status: v.status, at: v.lastLocationAt, ...fromPoint(v.lastLocation as any), driver: drivers.find((d) => String(d._id) === String(v.currentDriverId))?.name ?? null, shipments: trackings.filter((t) => String(t.vehicleId) === String(v._id)).map((t) => ({ shipmentId: t.shipmentId, eta: t.eta, distanceRemainingKm: t.distanceRemainingKm })) })),
  });
});

trackingRoutes.get("/vehicles/:id/trail", requirePerm("tracking.read"), async (req, res) => {
  if (req.ctx.customerId) throw forbidden();
  const since = new Date(Date.now() - Math.min(Number(req.query.hours ?? 8), 72) * 3600_000);
  const pts = await GpsLocation.find({ companyId: cid(req), vehicleId: idParam(req), recordedAt: { $gte: since } }, { location: 1, recordedAt: 1, speedKmh: 1 }).sort({ recordedAt: 1 }).limit(5000);
  res.json({ points: pts.map((p) => ({ ...fromPoint(p.location as any), at: p.recordedAt, speedKmh: p.speedKmh })) });
});

/** Nearest vehicles to a point (2dsphere $near), e.g. to pick who can take an urgent pickup. */
trackingRoutes.get("/nearby", requirePerm("tracking.read"), async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw badRequest("lat and lng are required");
  const vehicles = await Vehicle.find({ companyId: cid(req), status: { $in: ["available", "in_use"] }, lastLocation: { $near: { $geometry: toPoint({ lat, lng }), $maxDistance: Number(req.query.radiusM ?? 30000) } } }, { plate: 1, status: 1, lastLocation: 1, currentDriverId: 1, capacityKg: 1 }).limit(10);
  res.json({ vehicles });
});

// Geofences
trackingRoutes.get("/geofences", requirePerm("tracking.read"), async (req, res) => {
  res.json({ geofences: await Geofence.find({ companyId: cid(req) }).sort({ name: 1 }) });
});
const zGeofence = z.object({
  name: z.string().min(2).max(80), kind: z.enum(["depot", "customer_site", "restricted", "zone"]).default("zone"),
  center: zLatLng.optional(), radiusM: z.number().min(50).max(50_000).optional(),
  polygon: z.array(zLatLng).min(3).max(200).optional(),
  alertOnEnter: z.boolean().default(true), alertOnExit: z.boolean().default(false),
  notifyRoles: z.array(z.string()).max(10).default(["dispatcher", "ops_manager"]), active: z.boolean().default(true), warehouseId: zId.optional(),
});
function area(b: z.infer<typeof zGeofence>) {
  if (b.polygon) {
    const ring = b.polygon.map((p) => [p.lng, p.lat]);
    ring.push(ring[0]);
    return { area: { type: "Polygon", coordinates: [ring] }, center: undefined, radiusM: undefined };
  }
  if (!b.center || !b.radiusM) throw badRequest("Give either a polygon, or a center and radiusM");
  return { area: circlePolygon(b.center, b.radiusM), center: toPoint(b.center), radiusM: b.radiusM };
}
trackingRoutes.post("/geofences", requirePerm("geofences.manage"), async (req, res) => {
  const b = body(req, zGeofence);
  const g = await tx(async () => {
    const [g] = await Geofence.create([{ companyId: cid(req), ...b, ...area(b) }]);
    await audit(cid(req), actor(req.ctx), "geofence.created", { type: "geofence", id: g._id }, { name: b.name });
    return g;
  });
  res.status(201).json(g);
});
trackingRoutes.put("/geofences/:id", requirePerm("geofences.manage"), async (req, res) => {
  const b = body(req, zGeofence);
  const g = await Geofence.findOneAndUpdate({ companyId: cid(req), _id: idParam(req) }, { ...b, ...area(b) }, { new: true });
  if (!g) throw notFound("Geofence");
  res.json(g);
});
trackingRoutes.delete("/geofences/:id", requirePerm("geofences.manage"), async (req, res) => {
  const r = await Geofence.deleteOne({ companyId: cid(req), _id: idParam(req) });
  if (!r.deletedCount) throw notFound("Geofence");
  res.json({ ok: true });
});
