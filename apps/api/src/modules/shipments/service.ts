import { randomInt } from "node:crypto";
import { z } from "zod";
import { SYSTEM_ACTOR, can, type Ctx } from "../../core/auth";
import { badRequest, forbidden, notFound, unprocessable } from "../../core/errors";
import { zAddress, zId, money } from "../../core/http";
import { fromPoint, toPoint, tx, type LatLng } from "../../infra/db";
import { enqueue, every, registerJob } from "../../infra/queue";
import { emit } from "../../infra/socket";
import { decodeDataUrl, putFile } from "../../infra/storage";
import { Customer } from "../customers/models";
import { DriverAssignment } from "../drivers/models";
import { validateAllocation } from "../fleet/allocation";
import { Vehicle, VehicleMaintenance } from "../fleet/models";
import { Company } from "../identity/models";
import { notifyCustomer, notifyDriver, notifyRoles, type Note } from "../system/notify";
import { publishWebhook } from "../system/webhooks";
import { Warehouse, WarehouseInventory } from "../warehouse/models";
import { recordEvent } from "./events";
import { ACTIVE, FINAL, Shipment, ShipmentEvent, ShipmentItem, ShipmentTracking, type ShipmentDoc, type Status } from "./models";
import { quote, type Tariff } from "./pricing";
import { availableActions, loadShipment, podDistance, releaseVehicleIfIdle, transition, type Principal } from "./workflow";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newTrackingCode = () => `LT${Array.from({ length: 9 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")}`;

export const zItem = z.object({
  description: z.string().min(1).max(200), quantity: z.number().int().min(1).max(10_000).default(1), weightKg: z.number().positive().max(30_000),
  lengthCm: z.number().positive().max(2000).optional(), widthCm: z.number().positive().max(1000).optional(), heightCm: z.number().positive().max(1000).optional(),
  declaredValue: z.number().min(0).optional(), fragile: z.boolean().optional(), sku: z.string().max(60).optional(),
});
export const zBooking = z.object({
  customerId: zId.optional(),
  reference: z.string().max(80).optional(),
  serviceLevel: z.enum(["standard", "express", "same_day"]).default("standard"),
  pickup: zAddress.optional(),
  dropoff: zAddress,
  pickupWindow: z.object({ from: z.coerce.date(), to: z.coerce.date() }).optional(),
  originWarehouseId: zId.optional(),
  destinationWarehouseId: zId.optional(),
  items: z.array(zItem).min(1).max(100),
});
export type Booking = z.infer<typeof zBooking>;

async function tariffFor(companyId: string) {
  const company = await Company.findById(companyId);
  if (!company) throw notFound("Company");
  return { company, tariff: company.tariff as unknown as Tariff };
}

const warehouseAddress = (w: InstanceType<typeof Warehouse>) => ({ ...(w.address as any)?.toObject?.() ?? w.address, location: { lat: w.location!.coordinates[1], lng: w.location!.coordinates[0] }, contactName: w.name });

/** Resolves the booking's customer, pickup address and stock lines; shared by quote and booking. */
async function resolveBooking(ctx: Ctx, b: Booking) {
  const companyId = ctx.companyId!;
  const customerId = ctx.customerId ?? b.customerId;
  if (!customerId) throw badRequest("customerId is required");
  const customer = await Customer.findOne({ companyId, _id: customerId });
  if (!customer || customer.status !== "active") throw notFound("Customer");
  let pickup = b.pickup;
  const stockLines: { index: number; inventoryId: unknown; sku: string }[] = [];
  if (b.originWarehouseId) {
    const w = await Warehouse.findOne({ companyId, _id: b.originWarehouseId, active: true });
    if (!w) throw notFound("Warehouse");
    pickup = warehouseAddress(w);
    for (const [index, item] of b.items.entries()) {
      if (!item.sku) continue;
      const inv = await WarehouseInventory.findOne({ companyId, warehouseId: w._id, customerId, sku: item.sku });
      if (!inv) throw unprocessable(`SKU ${item.sku} isn't stocked for this customer at ${w.name}`, "unknown_sku");
      if (inv.onHand - inv.allocated < item.quantity) throw unprocessable(`Only ${inv.onHand - inv.allocated} of ${item.sku} available at ${w.name}`, "insufficient_stock");
      stockLines.push({ index, inventoryId: inv._id, sku: inv.sku });
    }
  }
  let dropoff = b.dropoff;
  if (b.destinationWarehouseId) {
    const w = await Warehouse.findOne({ companyId, _id: b.destinationWarehouseId, active: true });
    if (!w) throw notFound("Warehouse");
    dropoff = warehouseAddress(w);
  }
  if (!pickup && customer.defaultPickup?.location?.coordinates?.length) {
    const d = (customer.defaultPickup as any).toObject();
    pickup = { ...d, location: { lat: d.location.coordinates[1], lng: d.location.coordinates[0] } };
  }
  if (!pickup) throw badRequest("pickup address (or originWarehouseId) is required");
  return { customer, pickup, dropoff, stockLines };
}

export async function quoteBooking(ctx: Ctx, b: Booking) {
  const { tariff } = await tariffFor(ctx.companyId!);
  const { customer, pickup, dropoff } = await resolveBooking(ctx, b);
  return quote(tariff, pickup.location, dropoff.location, b.items, b.serviceLevel, customer.discountPct);
}

/** Step 1–2 of the workflow: the customer books, the price is calculated on the server. */
export async function createShipment(ctx: Ctx, b: Booking) {
  const companyId = ctx.companyId!;
  if (!can(ctx, "shipments.create")) throw forbidden();
  const { tariff } = await tariffFor(companyId);
  const { customer, pickup, dropoff, stockLines } = await resolveBooking(ctx, b);
  if (customer.creditHold) throw unprocessable(`New bookings are on hold for this account: ${customer.creditHoldReason ?? "unpaid invoices"}. Please settle open invoices first.`, "credit_hold");
  const q = await quote(tariff, pickup.location, dropoff.location, b.items, b.serviceLevel, customer.discountPct);
  const actor = { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" };
  return tx(async () => {
    const [s] = await Shipment.create([{
      companyId, trackingCode: newTrackingCode(), reference: b.reference, customerId: customer._id, createdBy: { userId: ctx.userId, name: ctx.name },
      serviceLevel: b.serviceLevel, pickup: addr(pickup), dropoff: addr(dropoff), pickupWindow: b.pickupWindow,
      originWarehouseId: b.originWarehouseId, destinationWarehouseId: b.destinationWarehouseId,
      weightKg: q.weightKg, volumeM3: q.volumeM3, packages: b.items.reduce((n, i) => n + i.quantity, 0),
      distanceKm: q.distanceKm, durationMin: q.durationMin, price: q.price, promisedBy: q.promisedBy,
    }]);
    await ShipmentItem.insertMany(b.items.map((i, idx) => ({ companyId, shipmentId: s._id, ...i, inventoryId: stockLines.find((l) => l.index === idx)?.inventoryId })));
    await recordEvent(companyId, s._id, actor, { type: "status", to: "requested", reason: "Booked", data: { action: "book", price: q.price.total, distanceSource: q.distanceSource } });
    return s;
  });
}

export const addr = (a: z.infer<typeof zAddress> | any) => ({ ...a, location: toPoint(a.location) });

/** Customer changes the delivery address before it's out for delivery. Price is recalculated; the difference is recorded. */
export async function changeAddress(ctx: Ctx, id: string, dropoff: z.infer<typeof zAddress>, reason: string) {
  const p: Principal = { ctx };
  if (!ctx.customerId && !can(ctx, "shipments.manage")) throw forbidden();
  const companyId = ctx.companyId!;
  const s0 = await loadShipment(p, id);
  const allowed: Status[] = ["requested", "approved", "assigned", "accepted", "picked_up", "in_transit", "failed_attempt", "on_hold"];
  if (!allowed.includes(s0.status as Status)) throw unprocessable(s0.status === "out_for_delivery" ? "The driver is already on the way to the current address" : `Can't change the address of a shipment that is ${s0.status.replace(/_/g, " ")}`, "too_late");
  if (s0.destinationWarehouseId) throw unprocessable("Inbound warehouse deliveries can't be redirected", "invalid_state");
  const { tariff } = await tariffFor(companyId);
  const customer = await Customer.findOne({ companyId, _id: s0.customerId });
  const items = await ShipmentItem.find({ companyId, shipmentId: s0._id });
  const q = await quote(tariff, fromPoint(s0.pickup!.location as any)!, dropoff.location, items.map((i) => i.toObject() as any), s0.serviceLevel as any, customer?.discountPct ?? 0);
  return tx(async () => {
    const s = await loadShipment(p, id);
    const old = { line1: s.dropoff!.line1, city: s.dropoff!.city, postcode: s.dropoff!.postcode };
    const oldTotal = s.price?.total ?? 0;
    s.dropoff = addr(dropoff) as any;
    s.price = q.price as any;
    s.distanceKm = q.distanceKm; s.durationMin = q.durationMin;
    s.addressChanges += 1;
    await s.save();
    await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { arrivalAlerted: false });
    await recordEvent(companyId, s._id, { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, {
      type: "address_change", from: s.status, to: s.status, reason,
      data: { old, new: { line1: dropoff.line1, city: dropoff.city, postcode: dropoff.postcode }, priceBefore: oldTotal, priceAfter: q.price.total, priceDifference: money(q.price.total - oldTotal) },
    });
    return s;
  });
}

/**
 * Step 4: dispatcher assigns a driver and vehicle. Also handles reassignment: before pickup the new
 * driver gets a fresh offer; after pickup (breakdown, handover) the dispatcher's assignment is
 * final and the shipment resumes.
 */
export async function assign(ctx: Ctx, id: string, input: { driverId: string; vehicleId: string; routeId?: string | null; reason?: string; scheduledFor?: Date }) {
  const companyId = ctx.companyId!;
  const s0 = await loadShipment({ ctx }, id);
  const { warnings } = await validateAllocation(companyId, input.driverId, input.vehicleId, String(s0.vehicleId) === input.vehicleId ? 0 : s0.weightKg ?? 0, { at: input.scheduledFor, excludeShipments: [id] });
  const actor = { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" };
  const s = await tx(async () => {
    const s = await loadShipment({ ctx }, id);
    const status = s.status as Status;
    const handover = ["picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning"].includes(status);
    if (!handover && !["approved", "assigned", "accepted"].includes(status)) throw unprocessable(`Can't assign a shipment that is ${status.replace(/_/g, " ")}`, "invalid_transition");
    if (!handover && !can(ctx, "dispatch.assign")) throw forbidden();
    const previous = s.driverId ? { driverId: String(s.driverId), vehicleId: String(s.vehicleId) } : null;
    if (s.assignmentId) await DriverAssignment.updateOne({ companyId, _id: s.assignmentId }, { status: "reassigned", reason: input.reason ?? "Reassigned by dispatch", respondedAt: new Date() });
    const [a] = await DriverAssignment.create([{ companyId, driverId: input.driverId, vehicleId: input.vehicleId, shipmentId: s._id, routeId: input.routeId ?? undefined, status: handover ? "accepted" : "offered", assignedBy: ctx.name, scheduledFor: input.scheduledFor, respondedAt: handover ? new Date() : undefined }]);
    s.driverId = a.driverId as any; s.vehicleId = a.vehicleId as any; s.assignmentId = a._id as any;
    if (input.routeId !== undefined) s.routeId = (input.routeId as any) ?? null;
    const from = status;
    if (!handover) s.status = "assigned";
    await s.save();
    if (handover) {
      await Vehicle.updateOne({ companyId, _id: input.vehicleId }, { status: "in_use", currentDriverId: input.driverId });
      await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { driverId: input.driverId, vehicleId: input.vehicleId });
    }
    await recordEvent(companyId, s._id, actor, {
      type: previous ? "assignment" : "status", from, to: s.status, reason: input.reason ?? (previous ? "Reassigned" : "Driver and vehicle assigned"),
      data: { action: "assign", driverId: input.driverId, vehicleId: input.vehicleId, previous, handover, routeId: input.routeId ?? null },
    });
    if (previous && previous.vehicleId !== input.vehicleId) await releaseVehicleIfIdle(companyId, previous.vehicleId, String(s._id));
    if (status === "on_hold") await transition({ ctx }, s, "resume", { reason: input.reason ?? "Reassigned to a new vehicle" });
    return s;
  });
  return { shipment: s, warnings };
}

/**
 * A vehicle breaks down: it's taken out of service with a breakdown repair record, loads on board
 * are put on hold, loads not yet collected go back to dispatch, and dispatch and fleet are alerted.
 */
export async function reportBreakdown(ctx: Ctx, vehicleId: string, input: { description: string; location?: LatLng | null }) {
  const companyId = ctx.companyId!;
  const vehicle = await Vehicle.findOne({ companyId, _id: vehicleId });
  if (!vehicle) throw notFound("Vehicle");
  if (ctx.driverId && !can(ctx, "fleet.manage") && String(vehicle.currentDriverId) !== ctx.driverId) {
    const drives = await Shipment.exists({ companyId, vehicleId, driverId: ctx.driverId, status: { $in: ACTIVE } });
    if (!drives) throw forbidden("You can only report a breakdown of the vehicle you're driving");
  }
  const reason = `Vehicle breakdown (${vehicle.plate}): ${input.description}`;
  const result = await tx(async () => {
    await Vehicle.updateOne({ companyId, _id: vehicleId }, { status: "out_of_service" });
    const [m] = await VehicleMaintenance.create([{ companyId, vehicleId, kind: "breakdown", status: "in_progress", description: input.description, startedAt: new Date(), reportedBy: ctx.name, location: input.location ? toPoint(input.location) : undefined }]);
    const onBoard = await Shipment.find({ companyId, vehicleId, status: { $in: ["picked_up", "in_transit", "out_for_delivery"] } });
    const notCollected = await Shipment.find({ companyId, vehicleId, status: { $in: ["assigned", "accepted"] } });
    const sys: Principal = { system: { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, companyId };
    for (const s of onBoard) await transition(sys, s, "hold", { reason, location: input.location, data: { breakdown: String(m._id) } });
    for (const s of notCollected) {
      await DriverAssignment.updateOne({ companyId, _id: s.assignmentId }, { status: "cancelled", reason });
      const from = s.status;
      s.status = "approved"; s.driverId = null; s.vehicleId = null; s.assignmentId = null;
      s.exception = { type: "vehicle_breakdown", reason, at: new Date() } as any;
      await s.save();
      await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { active: false, endedAt: new Date() });
      await recordEvent(companyId, s._id, { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, { type: "exception", from, to: "approved", reason, data: { action: "breakdown" } });
    }
    return { maintenanceId: m._id, onHold: onBoard.length, returnedToDispatch: notCollected.length };
  });
  await notifyRoles(companyId, ["dispatcher", "fleet_manager", "ops_manager"], { type: "vehicle.breakdown", title: `Breakdown: ${vehicle.plate}`, body: `${input.description}. ${result.onHold} shipment(s) on hold, ${result.returnedToDispatch} back to dispatch.`, link: "/dispatch", severity: "critical" });
  emit(`company:${companyId}`, "vehicle:status", { vehicleId, status: "out_of_service" });
  return result;
}

export const zPod = z.object({
  recipientName: z.string().min(1).max(120),
  signature: z.string().max(2_000_000).optional(),
  photo: z.string().max(7_000_000).optional(),
  notes: z.string().max(500).optional(),
  location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
  at: z.coerce.date().optional(),
});

/** Step 9: proof of delivery (recipient, signature and/or photo, where it happened). */
export async function deliver(ctx: Ctx, id: string, pod: z.infer<typeof zPod>) {
  const companyId = ctx.companyId!;
  if (!pod.signature && !pod.photo) throw unprocessable("Proof of delivery needs a signature or a photo", "pod_required");
  const sig = pod.signature ? decodeDataUrl(pod.signature) : null, photo = pod.photo ? decodeDataUrl(pod.photo) : null;
  if ((pod.signature && !sig) || (pod.photo && !photo)) throw badRequest("Signature and photo must be PNG, JPEG or WebP data URLs up to 5 MB");
  const company = await Company.findById(companyId);
  const [signatureKey, photoKey] = await Promise.all([sig && putFile(companyId, "pod", sig.body, sig.contentType), photo && putFile(companyId, "pod", photo.body, photo.contentType)]);
  return tx(async () => {
    const s = await loadShipment({ ctx }, id);
    const { distanceM, flagged } = podDistance(s, pod.location, company?.settings?.podMaxDistanceM ?? 250);
    s.pod = { recipientName: pod.recipientName, signatureKey: signatureKey || undefined, photoKey: photoKey || undefined, notes: pod.notes, at: pod.at ?? new Date(), location: pod.location ? toPoint(pod.location) : undefined, distanceFromDropoffM: distanceM ?? undefined, flagged } as any;
    return transition({ ctx }, s, "deliver", { at: pod.at, location: pod.location, reason: flagged ? `Delivered ${distanceM ?? "?"} m from the address (flagged)` : undefined, data: { recipient: pod.recipientName, podDistanceM: distanceM, podFlagged: flagged } });
  });
}

/** Damage: minor or major damage is recorded and the delivery continues; total damage ends it. */
export async function reportDamage(ctx: Ctx, id: string, input: { severity: "minor" | "major" | "total"; description: string; photo?: string }) {
  const companyId = ctx.companyId!;
  const photo = input.photo ? decodeDataUrl(input.photo) : null;
  const photoKey = photo ? await putFile(companyId, "damage", photo.body, photo.contentType) : undefined;
  return tx(async () => {
    const s = await loadShipment({ ctx }, id);
    s.damage = { severity: input.severity, description: input.description, photoKey, reportedAt: new Date() } as any;
    if (input.severity === "total") return transition({ ctx }, s, "damaged", { reason: input.description, data: { severity: input.severity } });
    if (!["picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning", "delivered"].includes(s.status)) throw unprocessable("Damage can only be reported once the goods have been collected", "invalid_state");
    if (!can(ctx, "shipments.manage") && !(ctx.driverId && String(s.driverId) === ctx.driverId)) throw forbidden();
    s.exception = { type: "damaged", reason: `${input.severity} damage: ${input.description}`, at: new Date() } as any;
    await s.save();
    await recordEvent(companyId, s._id, { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, { type: "exception", from: s.status, to: s.status, reason: input.description, data: { action: "damage_reported", severity: input.severity, photoKey } });
    return s;
  });
}

/** API view: shipment with items, history, tracking and the actions the viewer can take. */
export async function shipmentView(ctx: Ctx, s: ShipmentDoc) {
  const companyId = ctx.companyId!;
  const [items, events, tracking, customer] = await Promise.all([
    ShipmentItem.find({ companyId, shipmentId: s._id }),
    ShipmentEvent.find({ companyId, shipmentId: s._id }).sort({ at: 1, createdAt: 1 }),
    ShipmentTracking.findOne({ companyId, shipmentId: s._id }),
    Customer.findOne({ companyId, _id: s.customerId }, { name: 1, code: 1 }),
  ]);
  const internal = !ctx.customerId;
  return {
    ...s.toJSON(), customer,
    items,
    events: events.map((e) => ({ ...e.toJSON(), actor: internal ? e.actor : { name: e.actor?.role === "customer" ? e.actor.name : e.actor?.role === "system" ? "LogiTrack" : "LogiTrack team" } })),
    tracking,
    actions: availableActions({ ctx }, s),
  };
}

// ---------- Event fan-out (runs in the job worker) ----------

const label = (s: string) => s.replace(/_/g, " ");
const CUSTOMER_STATUS: Partial<Record<Status, Note>> = {
  approved: { type: "shipment.approved", title: "Booking confirmed", severity: "success" },
  rejected: { type: "shipment.rejected", title: "Booking declined", severity: "warning" },
  picked_up: { type: "shipment.picked_up", title: "Collected by our driver" },
  out_for_delivery: { type: "shipment.out_for_delivery", title: "Out for delivery today" },
  delivered: { type: "shipment.delivered", title: "Delivered", severity: "success" },
  failed_attempt: { type: "shipment.failed_attempt", title: "Delivery attempt unsuccessful", severity: "warning" },
  on_hold: { type: "shipment.on_hold", title: "Shipment delayed: on hold", severity: "warning" },
  returning: { type: "shipment.returning", title: "Being returned to sender", severity: "warning" },
  returned: { type: "shipment.returned", title: "Returned to sender", severity: "warning" },
  damaged: { type: "shipment.damaged", title: "Shipment damaged", severity: "critical" },
  lost: { type: "shipment.lost", title: "Shipment lost", severity: "critical" },
  cancelled: { type: "shipment.cancelled", title: "Shipment cancelled", severity: "warning" },
};

registerJob("shipment.event", async ({ companyId, id }) => {
  const e = await ShipmentEvent.findOne({ companyId, _id: id });
  if (!e) return;
  const s = await Shipment.findOne({ companyId, _id: e.shipmentId });
  if (!s) return;
  const code = s.trackingCode, link = `/shipments/${s._id}`, portal = `/portal/shipments/${s._id}`;
  const summary = { id: String(s._id), trackingCode: code, status: s.status, delayed: s.delayed, eta: s.eta, driverId: s.driverId, vehicleId: s.vehicleId, exception: s.exception };
  const payload = { ...e.toJSON(), trackingCode: code };
  emit(`company:${companyId}`, "shipment:update", { shipment: summary, event: payload });
  emit(`shipment:${s._id}`, "shipment:event", { shipment: summary, event: payload });
  const actorId = e.actor?.userId ?? undefined;
  const why = e.reason ? `: ${e.reason}` : "";
  const hookData = { shipmentId: String(s._id), trackingCode: code, reference: s.reference, status: s.status, previousStatus: e.from, reason: e.reason, at: e.at, eta: s.eta };

  switch (e.type) {
    case "status":
    case "exception": {
      const to = e.to as Status;
      if (e.data?.action === "book") {
        await notifyRoles(companyId, ["ops_manager"], { type: "shipment.requested", title: `New booking ${code}`, body: `${label(s.serviceLevel)} · ${s.price?.total} ${s.price?.currency}`, link }, actorId);
        await publishWebhook(companyId, "shipment.created", hookData, s.customerId);
        return;
      }
      const n = CUSTOMER_STATUS[to];
      if (n && e.from !== e.to) await notifyCustomer(companyId, s.customerId, { ...n, title: `${code}: ${n.title}`, body: e.reason ?? undefined, link: portal });
      if (to === "assigned") await notifyDriver(companyId, s.driverId, { type: "assignment.offered", title: `New delivery ${code}`, body: `${s.pickup?.city} → ${s.dropoff?.city}`, link: "/driver" });
      if (e.data?.action === "decline" || e.data?.action === "breakdown") await notifyRoles(companyId, ["dispatcher", "ops_manager"], { type: "assignment.cancelled", title: `${code} needs a new driver`, body: e.reason ?? undefined, link, severity: "critical" }, actorId);
      if (["on_hold", "damaged", "lost", "returning", "failed_attempt"].includes(to) || e.data?.action === "damage_reported") await notifyRoles(companyId, ["ops_manager", "dispatcher"], { type: `shipment.${to}`, title: `${code}: ${label(to)}`, body: e.reason ?? undefined, link, severity: ["lost", "damaged"].includes(to) ? "critical" : "warning" }, actorId);
      if (e.from !== e.to) await publishWebhook(companyId, "shipment.status_changed", hookData, s.customerId);
      if (e.type === "exception") await publishWebhook(companyId, "shipment.exception", { ...hookData, exception: e.data?.action }, s.customerId);
      if (to === "delivered") await publishWebhook(companyId, "shipment.delivered", { ...hookData, pod: { recipientName: s.pod?.recipientName, at: s.pod?.at, flagged: s.pod?.flagged } }, s.customerId);
      if (to === "delivered" || to === "returned") await enqueue("invoice.shipment", { companyId, shipmentId: String(s._id) }, { jobId: `inv-${s._id}` });
      if ((to === "lost" || to === "damaged") && s.invoiced) await enqueue("invoice.credit_shipment", { companyId, shipmentId: String(s._id), reason: e.reason }, { jobId: `cn-${s._id}` });
      if (to === "delivered" && s.destinationWarehouseId) await notifyRoles(companyId, ["warehouse_staff"], { type: "inbound.arrived", title: `Inbound ${code} arrived`, body: "Scan it to receive the goods into stock.", link: "/warehouse/scan" });
      return;
    }
    case "address_change":
      await notifyDriver(companyId, s.driverId, { type: "shipment.address_changed", title: `${code}: new delivery address`, body: `${s.dropoff?.line1}, ${s.dropoff?.city}`, link: "/driver", severity: "warning" });
      await notifyRoles(companyId, ["dispatcher"], { type: "shipment.address_changed", title: `${code}: address changed`, body: `${s.dropoff?.line1}, ${s.dropoff?.city} (price ${e.data?.priceDifference as number >= 0 ? "+" : ""}${e.data?.priceDifference})`, link }, actorId);
      await publishWebhook(companyId, "shipment.address_changed", { ...hookData, dropoff: { line1: s.dropoff?.line1, city: s.dropoff?.city, postcode: s.dropoff?.postcode }, price: s.price?.total }, s.customerId);
      return;
    case "delay":
      await notifyCustomer(companyId, s.customerId, { type: "shipment.delayed", title: `${code} is running late`, body: e.reason ?? undefined, link: portal, severity: "warning" });
      await notifyRoles(companyId, ["dispatcher", "ops_manager"], { type: "shipment.delayed", title: `${code} delayed`, body: e.reason ?? undefined, link, severity: "warning" });
      await publishWebhook(companyId, "shipment.delayed", { ...hookData, delayMinutes: s.delayMinutes, promisedBy: s.promisedBy }, s.customerId);
      return;
    case "arrival":
      await notifyCustomer(companyId, s.customerId, { type: "shipment.arriving", title: `${code}: driver arriving soon`, body: e.reason ?? undefined, link: portal, severity: "success" });
      return;
    case "assignment":
      await notifyDriver(companyId, s.driverId, { type: "assignment.handover", title: `${code} handed over to you`, body: e.reason ?? undefined, link: "/driver", severity: "warning" });
      return;
    case "geofence":
      return;
  }
});

/** Marks shipments that will miss (or have missed) their promised delivery time. */
export async function markDelayed(companyId: string, s: ShipmentDoc, expected: Date, why: string) {
  if (!s.promisedBy || expected <= s.promisedBy) return false;
  const minutes = Math.round((expected.getTime() - s.promisedBy.getTime()) / 60000);
  const r = await Shipment.updateOne({ companyId, _id: s._id, delayed: false }, { delayed: true, delayMinutes: minutes });
  if (!r.modifiedCount) {
    await Shipment.updateOne({ companyId, _id: s._id }, { delayMinutes: minutes });
    return false;
  }
  await recordEvent(companyId, s._id, SYSTEM_ACTOR, { type: "delay", from: s.status, to: s.status, reason: why, data: { promisedBy: s.promisedBy, expected, delayMinutes: minutes } });
  return true;
}

registerJob("shipments.detect_delays", async () => {
  const now = new Date();
  const late = await Shipment.find({ status: { $nin: FINAL }, delayed: false, promisedBy: { $lt: now } }).setOptions({ allTenants: true }).limit(1000);
  let n = 0;
  for (const s of late) if (await markDelayed(String(s.companyId), s, now, `Not delivered by the promised time (${s.promisedBy!.toISOString().slice(0, 16).replace("T", " ")} UTC)`)) n++;
  return { delayed: n };
});
every("shipments.detect_delays", 5 * 60_000);
