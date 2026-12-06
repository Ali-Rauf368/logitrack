import { env } from "../config/env";
import type { LatLng } from "./db";
import { logger } from "./logger";

/**
 * Distances and travel times. With GOOGLE_MAPS_API_KEY set, uses Google's Routes API with
 * traffic-aware routing. Without it, estimates from great-circle distance with a road factor
 * and an average speed, so everything still works offline and in tests.
 */
export interface Leg { distanceKm: number; durationMin: number; source: "google" | "estimate"; polyline?: string }

const ROAD_FACTOR = 1.25, AVG_KMH = 42;

export function haversineKm(a: LatLng, b: LatLng) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function estimateLeg(a: LatLng, b: LatLng): Leg {
  const distanceKm = haversineKm(a, b) * ROAD_FACTOR;
  return { distanceKm: round(distanceKm), durationMin: Math.round((distanceKm / AVG_KMH) * 60), source: "estimate" };
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export async function routeLeg(a: LatLng, b: LatLng, departAt = new Date()): Promise<Leg> {
  if (!env.googleMapsKey) return estimateLeg(a, b);
  try {
    const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Goog-Api-Key": env.googleMapsKey, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline" },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: a.lat, longitude: a.lng } } },
        destination: { location: { latLng: { latitude: b.lat, longitude: b.lng } } },
        travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE", departureTime: departAt > new Date() ? departAt.toISOString() : undefined,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`Routes API ${res.status}`);
    const r = ((await res.json()) as any).routes?.[0];
    if (!r) throw new Error("No route");
    return { distanceKm: round(r.distanceMeters / 1000), durationMin: Math.round(parseInt(r.duration, 10) / 60), source: "google", polyline: r.polyline?.encodedPolyline };
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "Routing API failed; using estimate");
    return estimateLeg(a, b);
  }
}

/** Square matrix of travel times (minutes) and distances (km) between points. */
export async function matrix(points: LatLng[]): Promise<{ km: number[][]; min: number[][]; source: Leg["source"] }> {
  const n = points.length;
  const est = () => {
    const km = points.map((a) => points.map((b) => estimateLeg(a, b).distanceKm));
    const min = km.map((row) => row.map((d) => (d / AVG_KMH) * 60));
    return { km, min, source: "estimate" as const };
  };
  // Distance Matrix allows at most 100 elements per request; larger plans fall back to estimates.
  if (!env.googleMapsKey || n * n > 100) return est();
  try {
    const coords = points.map((p) => `${p.lat},${p.lng}`).join("|");
    const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${coords}&destinations=${coords}&departure_time=now&traffic_model=best_guess&key=${env.googleMapsKey}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    const body = (await res.json()) as any;
    if (body.status !== "OK") throw new Error(body.status);
    const km = body.rows.map((r: any) => r.elements.map((e: any) => (e.status === "OK" ? e.distance.value / 1000 : Infinity)));
    const min = body.rows.map((r: any) => r.elements.map((e: any) => (e.status === "OK" ? (e.duration_in_traffic ?? e.duration).value / 60 : Infinity)));
    return { km, min, source: "google" };
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "Distance Matrix failed; using estimates");
    return est();
  }
}

export const AVERAGE_SPEED_KMH = AVG_KMH;
