import { env } from "../../config/env";
import { fromPoint, type LatLng } from "../../infra/db";
import { haversineKm } from "../../infra/maps";
import { logger } from "../../infra/logger";
import { Vehicle } from "../fleet/models";
import { Shipment } from "../shipments/models";
import { ingest } from "./service";

/**
 * Demo only (SIMULATOR=demo): moves every vehicle on an active delivery toward its next stop
 * and feeds the positions through the normal GPS ingest, so the live map, ETAs, arrival
 * alerts and geofences can be seen without real devices. Movement is sped up.
 */
const TICK_MS = 3000, STEP_KM = 0.35;

function toward(from: LatLng, to: LatLng, km: number): LatLng {
  const d = haversineKm(from, to);
  if (d <= km) return to;
  const f = km / d;
  return { lat: from.lat + (to.lat - from.lat) * f, lng: from.lng + (to.lng - from.lng) * f };
}

export function startSimulator() {
  if (env.simulator !== "demo" || env.isTest) return;
  const positions = new Map<string, LatLng>();
  const timer = setInterval(async () => {
    try {
      const active = await Shipment.find({ status: { $in: ["accepted", "picked_up", "in_transit", "out_for_delivery", "returning"] }, driverId: { $ne: null } }).setOptions({ allTenants: true }).sort({ updatedAt: 1 });
      const byDriver = new Map<string, InstanceType<typeof Shipment>>();
      for (const s of active) if (!byDriver.has(String(s.driverId))) byDriver.set(String(s.driverId), s);
      for (const [driverId, s] of byDriver) {
        const target = fromPoint(((s.status === "accepted" ? s.pickup : s.status === "returning" ? s.pickup : s.dropoff) as any).location)!;
        let start = positions.get(driverId);
        if (!start) {
          const v = await Vehicle.findOne({ companyId: s.companyId, _id: s.vehicleId }, { lastLocation: 1 });
          start = fromPoint(v?.lastLocation as any) ?? fromPoint(s.pickup!.location as any)!;
        }
        if (haversineKm(start, target) < 0.02) continue; // parked at the stop, waiting for the driver
        const next = toward(start, target, STEP_KM);
        positions.set(driverId, next);
        const heading = (Math.atan2(target.lng - start.lng, target.lat - start.lat) * 180) / Math.PI;
        await ingest(String(s.companyId), driverId, [{ ...next, speedKmh: 38 + Math.round(Math.random() * 20), heading: (heading + 360) % 360, accuracyM: 8 }], "simulator");
      }
    } catch (e) { logger.warn({ err: (e as Error).message }, "simulator tick failed"); }
  }, TICK_MS);
  timer.unref();
  logger.info("GPS simulator running (demo)");
}
