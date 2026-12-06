import { SYSTEM_ACTOR, can, type Ctx } from "../../core/auth";
import { forbidden, unprocessable } from "../../core/errors";
import { fromPoint, toPoint, type LatLng } from "../../infra/db";
import { AVERAGE_SPEED_KMH, haversineKm } from "../../infra/maps";
import { emit } from "../../infra/socket";
import { Vehicle } from "../fleet/models";
import { Company } from "../identity/models";
import { recordEvent } from "../shipments/events";
import { Shipment, ShipmentTracking } from "../shipments/models";
import { markDelayed } from "../shipments/service";
import { notifyRoles } from "../system/notify";
import { Geofence, GpsLocation } from "./models";

export interface GpsPoint { lat: number; lng: number; speedKmh?: number; heading?: number; accuracyM?: number; recordedAt?: Date }
const MOVING: string[] = ["accepted", "picked_up", "in_transit", "out_for_delivery", "failed_attempt", "returning"];
const ROAD = 1.25;

/**
 * GPS ingest for a driver's device (live, or a batch replayed after being offline). Stores the
 * history, then updates live tracking from the newest point: ETA, delay detection, arrival
 * alerts and geofence enter/exit. Points older than the last one seen only go into history.
 */
export async function ingest(companyId: string, driverId: string, points: GpsPoint[], source: "device" | "simulator" | "offline_sync" = "device", by?: Ctx) {
  if (!points.length) return { stored: 0 };
  if (by && !can(by, "tracking.write")) throw forbidden();
  const now = Date.now();
  const clean = points
    .map((p) => ({ ...p, recordedAt: p.recordedAt ? new Date(p.recordedAt) : new Date() }))
    .filter((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && p.recordedAt.getTime() <= now + 60_000 && (p.accuracyM ?? 0) < 500)
    .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  if (!clean.length) throw unprocessable("No valid GPS points", "invalid_points");

  const shipments = await Shipment.find({ companyId, driverId, status: { $in: MOVING } });
  const vehicleId = shipments.find((s) => s.vehicleId)?.vehicleId ?? (await Vehicle.findOne({ companyId, currentDriverId: driverId }, { _id: 1 }))?._id;
  await GpsLocation.insertMany(clean.map((p) => ({
    companyId, driverId, vehicleId, shipmentIds: shipments.map((s) => s._id),
    location: toPoint(p), speedKmh: p.speedKmh, heading: p.heading, accuracyM: p.accuracyM, recordedAt: p.recordedAt, source,
  })), { ordered: false });

  const last = clean[clean.length - 1];
  const vehicle = vehicleId ? await Vehicle.findOne({ companyId, _id: vehicleId }) : null;
  if (vehicle?.lastLocationAt && vehicle.lastLocationAt >= last.recordedAt) return { stored: clean.length, live: false };
  const prev = fromPoint(vehicle?.lastLocation as any);
  const moved = prev ? haversineKm(prev, last) : 0;
  if (vehicle) await Vehicle.updateOne({ companyId, _id: vehicle._id }, { lastLocation: toPoint(last), lastLocationAt: last.recordedAt, ...(moved > 0.01 ? { $inc: { odometerKm: Math.round(moved * 10) / 10 } } : {}) });

  const company = await Company.findById(companyId);
  const alertM = company?.settings?.arrivalAlertM ?? 800;
  const live = { driverId, vehicleId: vehicleId ? String(vehicleId) : null, plate: vehicle?.plate, lat: last.lat, lng: last.lng, speedKmh: last.speedKmh ?? null, heading: last.heading ?? null, at: last.recordedAt, shipments: [] as unknown[] };

  for (const s of shipments) {
    const target = fromPoint((s.status === "accepted" ? s.pickup : s.dropoff)!.location as any)!;
    const crowKm = haversineKm(last, target);
    const remainingKm = Math.round(crowKm * ROAD * 10) / 10;
    const speed = last.speedKmh && last.speedKmh > 15 ? (last.speedKmh + AVERAGE_SPEED_KMH) / 2 : AVERAGE_SPEED_KMH;
    const eta = new Date(last.recordedAt.getTime() + (remainingKm / speed) * 3600_000 + (s.status === "accepted" ? ((s.durationMin ?? 0) + 10) * 60_000 : 0));
    const t = await ShipmentTracking.findOneAndUpdate(
      { companyId, shipmentId: s._id },
      { $set: { location: toPoint(last), speedKmh: last.speedKmh, heading: last.heading, updatedAt: last.recordedAt, distanceRemainingKm: remainingKm, eta, driverId, vehicleId, active: true }, $inc: { traveledKm: Math.round(moved * 100) / 100, points: clean.length } },
      { upsert: true, new: true },
    );
    if (!s.eta || Math.abs(s.eta.getTime() - eta.getTime()) > 2 * 60_000) await Shipment.updateOne({ companyId, _id: s._id }, { eta });
    if (s.status !== "on_hold") await markDelayed(companyId, s, eta, `Expected around ${eta.toISOString().slice(11, 16)} UTC, after the promised time`);
    if (["in_transit", "out_for_delivery"].includes(s.status) && !t.arrivalAlerted && crowKm * 1000 <= alertM) {
      await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { arrivalAlerted: true });
      await recordEvent(companyId, s._id, SYSTEM_ACTOR, { type: "arrival", from: s.status, to: s.status, reason: `Driver is about ${Math.max(1, Math.round((remainingKm / speed) * 60))} min away`, location: last, at: last.recordedAt });
    }
    const point = { shipmentId: String(s._id), trackingCode: s.trackingCode, status: s.status, lat: last.lat, lng: last.lng, eta, distanceRemainingKm: remainingKm, at: last.recordedAt };
    live.shipments.push(point);
    emit(`shipment:${s._id}`, "shipment:location", point);
  }
  emit(`company:${companyId}`, "vehicle:location", live);
  if (vehicle) await checkGeofences(companyId, vehicle, last, shipments.map((s) => s._id));
  return { stored: clean.length, live: true };
}

/** Detects geofence enter/exit by comparing the fences containing the new point with the ones the vehicle was in. */
async function checkGeofences(companyId: string, vehicle: InstanceType<typeof Vehicle>, at: LatLng, shipmentIds: unknown[]) {
  const inside = await Geofence.find({ companyId, active: true, area: { $geoIntersects: { $geometry: toPoint(at) } } });
  const before = new Set((vehicle.insideGeofences ?? []).map(String));
  const now = new Set(inside.map((g) => String(g._id)));
  const entered = inside.filter((g) => !before.has(String(g._id)));
  const exitedIds = [...before].filter((id) => !now.has(id));
  if (!entered.length && !exitedIds.length) return;
  const exited = exitedIds.length ? await Geofence.find({ companyId, _id: { $in: exitedIds } }) : [];
  await Vehicle.updateOne({ companyId, _id: vehicle._id }, { insideGeofences: [...now] });
  for (const [g, transition] of [...entered.map((g) => [g, "entered"] as const), ...exited.map((g) => [g, "exited"] as const)]) {
    emit(`company:${companyId}`, "geofence", { geofenceId: String(g._id), name: g.name, kind: g.kind, transition, vehicleId: String(vehicle._id), plate: vehicle.plate, lat: at.lat, lng: at.lng, at: new Date() });
    const alert = transition === "entered" ? g.alertOnEnter : g.alertOnExit;
    if (alert) await notifyRoles(companyId, g.notifyRoles, { type: `geofence.${transition}`, title: `${vehicle.plate} ${transition} ${g.name}`, body: g.kind === "restricted" ? "Restricted zone" : undefined, link: "/tracking", severity: g.kind === "restricted" ? "critical" : "info" });
    for (const id of shipmentIds) await recordEvent(companyId, id, SYSTEM_ACTOR, { type: "geofence", reason: `${vehicle.plate} ${transition} ${g.name}`, location: at, data: { geofenceId: String(g._id), transition, kind: g.kind } });
  }
}

/** Circle → GeoJSON polygon (MongoDB has no circle geometry for $geoIntersects). */
export function circlePolygon(center: LatLng, radiusM: number, steps = 32) {
  const ring: number[][] = [];
  const dLat = radiusM / 111_320, dLng = radiusM / (111_320 * Math.cos((center.lat * Math.PI) / 180));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([center.lng + dLng * Math.cos(a), center.lat + dLat * Math.sin(a)]);
  }
  ring.push(ring[0]);
  return { type: "Polygon" as const, coordinates: [ring] };
}

/** Route history for a shipment, thinned to at most `max` points. */
export async function routeHistory(companyId: string, shipmentId: string, max = 500) {
  const pts = await GpsLocation.find({ companyId, shipmentIds: shipmentId }, { location: 1, recordedAt: 1, speedKmh: 1 }).sort({ recordedAt: 1 }).limit(20_000);
  const step = Math.max(1, Math.ceil(pts.length / max));
  return pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((p) => ({ lat: p.location!.coordinates[1], lng: p.location!.coordinates[0], at: p.recordedAt, speedKmh: p.speedKmh }));
}
