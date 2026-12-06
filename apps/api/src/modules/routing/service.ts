import { z } from "zod";
import type { Ctx } from "../../core/auth";
import { notFound, unprocessable } from "../../core/errors";
import { money, zId } from "../../core/http";
import { fromPoint, toPoint, tx, type LatLng } from "../../infra/db";
import { matrix } from "../../infra/maps";
import { validateAllocation } from "../fleet/allocation";
import { Vehicle } from "../fleet/models";
import { Company } from "../identity/models";
import { Shipment } from "../shipments/models";
import { assign } from "../shipments/service";
import { Warehouse } from "../warehouse/models";
import { optimise, routeCost, type Task } from "./optimizer";
import { Route, RouteStop } from "./models";

export const zPlan = z.object({
  driverId: zId, vehicleId: zId, shipmentIds: z.array(zId).min(1).max(60),
  departAt: z.coerce.date().default(() => new Date()),
  startWarehouseId: zId.optional(),
  returnToDepot: z.boolean().default(true),
  serviceMin: z.number().int().min(0).max(120).default(8),
  name: z.string().max(80).optional(),
});
export type Plan = z.infer<typeof zPlan>;

/** Builds an optimised multi-stop plan with timings, distance and fuel estimate (nothing is saved). */
export async function planRoute(companyId: string, p: Plan) {
  const shipments = await Shipment.find({ companyId, _id: { $in: p.shipmentIds } });
  if (shipments.length !== new Set(p.shipmentIds).size) throw notFound("One or more shipments");
  const bad = shipments.filter((s) => !["approved", "assigned", "accepted", "picked_up", "in_transit"].includes(s.status));
  if (bad.length) throw unprocessable(`Can't route ${bad.map((s) => `${s.trackingCode} (${s.status.replace(/_/g, " ")})`).join(", ")}`, "invalid_state");
  const vehicle = await Vehicle.findOne({ companyId, _id: p.vehicleId });
  if (!vehicle) throw notFound("Vehicle");
  const company = await Company.findById(companyId);
  let start: LatLng | null = null, startName = "Start";
  const depot = p.startWarehouseId ? await Warehouse.findOne({ companyId, _id: p.startWarehouseId }) : vehicle.homeWarehouseId ? await Warehouse.findOne({ companyId, _id: vehicle.homeWarehouseId }) : null;
  if (depot) { start = fromPoint(depot.location as any); startName = depot.name; } else start = fromPoint(vehicle.lastLocation as any);
  if (!start) throw unprocessable("Choose a start depot: the vehicle has no home depot or last known location", "no_start");

  // Nodes: 0 = start, then a pickup (if not yet collected) and a delivery per shipment.
  const nodes: { kind: "start" | "pickup" | "delivery"; at: LatLng; shipment?: (typeof shipments)[number] }[] = [{ kind: "start", at: start }];
  const tasks: Task[] = [];
  for (const s of shipments) {
    const onBoard = ["picked_up", "in_transit"].includes(s.status);
    const pickup = onBoard ? null : nodes.push({ kind: "pickup", at: fromPoint(s.pickup!.location as any)!, shipment: s }) - 1;
    const delivery = nodes.push({ kind: "delivery", at: fromPoint(s.dropoff!.location as any)!, shipment: s }) - 1;
    tasks.push({ pickup, delivery });
  }
  const m = await matrix(nodes.map((n) => n.at));
  const ret = p.returnToDepot ? 0 : null;
  const best = optimise(tasks, m.min, ret);
  const naive = tasks.flatMap((t) => (t.pickup === null ? [t.delivery] : [t.pickup, t.delivery]));
  const km = (order: number[]) => routeCost(order, m.km, ret);

  let clock = p.departAt.getTime(), prev = 0;
  const stops = best.order.map((n, i) => {
    const node = nodes[n];
    clock += m.min[prev][n] * 60_000;
    const leg = { km: money(m.km[prev][n]), min: Math.round(m.min[prev][n]) };
    prev = n;
    const arrival = new Date(clock);
    clock += p.serviceMin * 60_000;
    const s = node.shipment!;
    const a = node.kind === "pickup" ? s.pickup! : s.dropoff!;
    return { sequence: i + 1, kind: node.kind as "pickup" | "delivery", shipmentId: String(s._id), trackingCode: s.trackingCode, location: node.at, address: `${a.line1}, ${a.city}`, plannedArrival: arrival, windowEnd: node.kind === "delivery" ? s.promisedBy : undefined, legKm: leg.km, legMin: leg.min, late: node.kind === "delivery" && s.promisedBy ? arrival > s.promisedBy : false };
  });
  if (ret !== null && stops.length) {
    clock += m.min[prev][0] * 60_000;
    stops.push({ sequence: stops.length + 1, kind: "return_to_depot" as any, shipmentId: "", trackingCode: "", location: start, address: startName, plannedArrival: new Date(clock), windowEnd: undefined, legKm: money(m.km[prev][0]), legMin: Math.round(m.min[prev][0]), late: false });
  }
  const totalKm = money(km(best.order));
  const fuelLiters = money((totalKm * vehicle.consumptionPer100) / 100);
  return {
    stops, start, startName, startWarehouseId: depot?._id ?? null,
    totalKm, totalMin: Math.round(best.cost + stops.filter((s) => s.kind !== ("return_to_depot" as any)).length * p.serviceMin),
    naiveKm: money(km(naive)), savingKm: money(km(naive) - totalKm),
    fuelLiters, fuelCost: money(fuelLiters * (company?.settings?.fuelPricePerLiter ?? 1.7)),
    loadKg: shipments.reduce((s, x) => s + (x.weightKg ?? 0), 0), capacityKg: vehicle.capacityKg,
    lateStops: stops.filter((s) => s.late).length,
    distanceSource: m.source, algorithm: "nearest-neighbour + 2-opt/or-opt (pickup before delivery)",
  };
}

/** Saves the plan and assigns every shipment on it to the driver and vehicle. */
export async function createRoute(ctx: Ctx, p: Plan) {
  const companyId = ctx.companyId!;
  const plan = await planRoute(companyId, p);
  const { warnings } = await validateAllocation(companyId, p.driverId, p.vehicleId, 0, { at: p.departAt });
  if (plan.loadKg > plan.capacityKg) throw unprocessable(`Load of ${plan.loadKg} kg is over the vehicle's ${plan.capacityKg} kg capacity`, "over_capacity");
  const route = await tx(async () => {
    const [route] = await Route.create([{
      companyId, name: p.name ?? `Route ${p.departAt.toISOString().slice(0, 10)}`, date: p.departAt, driverId: p.driverId, vehicleId: p.vehicleId,
      startWarehouseId: plan.startWarehouseId, startLocation: toPoint(plan.start), departAt: p.departAt, shipmentIds: p.shipmentIds,
      totalKm: plan.totalKm, totalMin: plan.totalMin, fuelLiters: plan.fuelLiters, fuelCost: plan.fuelCost, naiveKm: plan.naiveKm,
      algorithm: plan.algorithm, distanceSource: plan.distanceSource, createdBy: { userId: ctx.userId, name: ctx.name },
    }]);
    await RouteStop.insertMany(plan.stops.map((s) => ({ companyId, routeId: route._id, sequence: s.sequence, kind: s.kind, shipmentId: s.shipmentId || undefined, location: toPoint(s.location), address: s.address, plannedArrival: s.plannedArrival, windowEnd: s.windowEnd, legKm: s.legKm, legMin: s.legMin, serviceMin: p.serviceMin })));
    return route;
  });
  const assignments = [];
  for (const id of p.shipmentIds) {
    const r = await assign(ctx, id, { driverId: p.driverId, vehicleId: p.vehicleId, routeId: String(route._id), scheduledFor: p.departAt, reason: `Planned on ${route.name}` });
    assignments.push(String(r.shipment._id));
  }
  return { route, plan, warnings, assigned: assignments.length };
}

export async function routeDetail(companyId: string, id: string) {
  const route = await Route.findOne({ companyId, _id: id });
  if (!route) throw notFound("Route");
  const stops = await RouteStop.find({ companyId, routeId: id }).sort({ sequence: 1 });
  const shipments = await Shipment.find({ companyId, _id: { $in: route.shipmentIds } }, { trackingCode: 1, status: 1, dropoff: 1, pickup: 1, eta: 1, delayed: 1 });
  return { route, stops, shipments };
}
