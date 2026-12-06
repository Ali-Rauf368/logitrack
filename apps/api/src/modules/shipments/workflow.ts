import type { Actor, Ctx } from "../../core/auth";
import { can } from "../../core/auth";
import { forbidden, notFound, unprocessable } from "../../core/errors";
import type { Permission } from "../../core/permissions";
import { fromPoint, toPoint, type LatLng } from "../../infra/db";
import { haversineKm } from "../../infra/maps";
import { DriverAssignment } from "../drivers/models";
import { Vehicle } from "../fleet/models";
import { Company } from "../identity/models";
import { allocate, consume, release, restock } from "../warehouse/stock";
import { recordEvent } from "./events";
import { ACTIVE, Shipment, ShipmentEvent, ShipmentItem, ShipmentTracking, type ShipmentDoc, type Status } from "./models";

/**
 * Shipment state machine. Each action lists the states it may start from, the state it leads
 * to, who may perform it, and whether a reason is required. Every transition is stored as a
 * shipment event with actor, timestamp and reason.
 */
type Who = Permission | "assigned_driver" | "own_customer" | "system";
interface Rule { from: Status[]; to: Status; who: Who[]; reason?: boolean; exception?: string }

export const ACTIONS = {
  approve: { from: ["requested"], to: "approved", who: ["shipments.approve"] },
  reject: { from: ["requested"], to: "rejected", who: ["shipments.approve"], reason: true },
  cancel: { from: ["requested", "approved", "assigned", "accepted"], to: "cancelled", who: ["shipments.manage", "own_customer"], reason: true },
  accept: { from: ["assigned"], to: "accepted", who: ["assigned_driver"] },
  /** Driver cancels an assignment before pickup: the shipment goes back to dispatch. */
  decline: { from: ["assigned", "accepted"], to: "approved", who: ["assigned_driver", "dispatch.assign"], reason: true, exception: "driver_cancelled" },
  pickup: { from: ["accepted"], to: "picked_up", who: ["assigned_driver", "warehouse.manage"] },
  depart: { from: ["picked_up"], to: "in_transit", who: ["assigned_driver", "system"] },
  out_for_delivery: { from: ["in_transit"], to: "out_for_delivery", who: ["assigned_driver", "system"] },
  deliver: { from: ["out_for_delivery", "in_transit"], to: "delivered", who: ["assigned_driver"] },
  fail_attempt: { from: ["out_for_delivery"], to: "failed_attempt", who: ["assigned_driver"], reason: true, exception: "delivery_failed" },
  reschedule: { from: ["failed_attempt"], to: "in_transit", who: ["dispatch.assign", "shipments.manage"] },
  hold: { from: ["picked_up", "in_transit", "out_for_delivery"], to: "on_hold", who: ["shipments.manage", "assigned_driver", "system"], reason: true, exception: "on_hold" },
  resume: { from: ["on_hold"], to: "in_transit", who: ["dispatch.assign", "shipments.manage", "system"] },
  return: { from: ["failed_attempt", "on_hold", "in_transit"], to: "returning", who: ["shipments.manage", "system"], reason: true, exception: "return_to_sender" },
  returned: { from: ["returning"], to: "returned", who: ["assigned_driver", "warehouse.manage", "shipments.manage"] },
  damaged: { from: ["picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning"], to: "damaged", who: ["shipments.manage", "assigned_driver"], reason: true, exception: "damaged" },
  lost: { from: ["picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning"], to: "lost", who: ["shipments.manage"], reason: true, exception: "lost" },
} satisfies Record<string, Rule>;
export type Action = keyof typeof ACTIONS;

export interface TransitionOpts {
  reason?: string;
  at?: Date;
  location?: LatLng | null;
  data?: Record<string, unknown>;
  /** Set by the caller when it already ran side effects that replace the defaults (e.g. POD). */
  scannedCode?: string;
}

/** Who is acting: a signed-in user, or the platform itself (jobs, simulator). */
export type Principal = { ctx: Ctx } | { system: Actor; companyId: string };
export const principalActor = (p: Principal): Actor => ("ctx" in p ? { userId: p.ctx.userId, name: p.ctx.name, role: p.ctx.role ?? "" } : p.system);
const companyOf = (p: Principal) => ("ctx" in p ? p.ctx.companyId! : p.companyId);

export function allowed(p: Principal, rule: Rule, s: ShipmentDoc) {
  if (!("ctx" in p)) return rule.who.includes("system");
  const { ctx } = p;
  return rule.who.some((w) =>
    w === "assigned_driver" ? Boolean(ctx.driverId && s.driverId && String(s.driverId) === ctx.driverId && can(ctx, "shipments.update_status"))
      : w === "own_customer" ? Boolean(ctx.customerId && String(s.customerId) === ctx.customerId)
        : w === "system" ? false
          : !ctx.customerId && can(ctx, w),
  );
}

/** Which actions this principal could take on the shipment right now (for UI buttons). */
export function availableActions(p: Principal, s: ShipmentDoc): Action[] {
  return (Object.keys(ACTIONS) as Action[]).filter((a) => {
    const r: Rule = ACTIONS[a];
    return r.from.includes(s.status as Status) && allowed(p, r, s);
  });
}

/** Loads a shipment the principal may see (customers: their own; drivers: assigned to them). */
export async function loadShipment(p: Principal, id: string) {
  const filter: Record<string, unknown> = { companyId: companyOf(p), _id: id };
  if ("ctx" in p && p.ctx.customerId) filter.customerId = p.ctx.customerId;
  const s = await Shipment.findOne(filter);
  if (!s) throw notFound("Shipment");
  if ("ctx" in p && p.ctx.driverId && !can(p.ctx, "dispatch.assign") && !can(p.ctx, "warehouse.manage") && String(s.driverId) !== p.ctx.driverId) throw notFound("Shipment");
  return s;
}

const itemsOf = (companyId: string, shipmentId: unknown) => ShipmentItem.find({ companyId, shipmentId, inventoryId: { $ne: null } });
const ALLOCATED: Status[] = ["approved", "assigned", "accepted"];

/** Run inside tx(). Validates, applies side effects, saves (optimistic concurrency) and records the event. */
export async function transition(p: Principal, s: ShipmentDoc, action: Action, opts: TransitionOpts = {}) {
  const rule: Rule = ACTIONS[action];
  const companyId = companyOf(p), actor = principalActor(p);
  const from = s.status as Status;
  if (!rule.from.includes(from)) throw unprocessable(`Can't ${action.replace(/_/g, " ")} a shipment that is ${from.replace(/_/g, " ")}`, "invalid_transition");
  if (!allowed(p, rule, s)) throw forbidden(`You can't ${action.replace(/_/g, " ")} this shipment`);
  const reason = opts.reason?.trim();
  if (rule.reason && !reason) throw unprocessable("A reason is required", "reason_required");
  if (action === "cancel" && "ctx" in p && p.ctx.customerId && !["requested", "approved"].includes(from)) throw unprocessable("A driver is already assigned. Contact us to cancel this shipment.", "too_late_to_cancel");

  const by = { userId: actor.userId, name: actor.name };
  // Offline devices report their own clock: keep it, but never before the last recorded event,
  // so the history stays in order (the original device time is kept in the event data).
  let at = opts.at ?? new Date();
  if (opts.at) {
    const last = await ShipmentEvent.findOne({ companyId, shipmentId: s._id }, { at: 1 }).sort({ at: -1 });
    if (last && last.at > at) { opts.data = { ...opts.data, deviceTime: at }; at = last.at; }
  }
  const company = await Company.findById(companyId);
  const extra: Record<string, unknown> = {};

  switch (action) {
    case "approve":
      // Stock shipped from our warehouses is reserved as soon as the booking is approved.
      if (s.originWarehouseId) await allocate(companyId, await itemsOf(companyId, s._id), s._id, by);
      break;
    case "reject":
      break;
    case "cancel":
      if (ALLOCATED.includes(from)) await release(companyId, await itemsOf(companyId, s._id), s._id, by, `Shipment cancelled: ${reason}`);
      await closeAssignment(companyId, s, "cancelled", reason);
      break;
    case "accept": {
      await DriverAssignment.updateOne({ companyId, _id: s.assignmentId }, { status: "accepted", respondedAt: at });
      await Vehicle.updateOne({ companyId, _id: s.vehicleId }, { status: "in_use", currentDriverId: s.driverId });
      // GPS tracking for this shipment starts when the driver accepts.
      await ShipmentTracking.findOneAndUpdate({ companyId, shipmentId: s._id }, { $set: { driverId: s.driverId, vehicleId: s.vehicleId, active: true, startedAt: at, arrivalAlerted: false } }, { upsert: true });
      break;
    }
    case "decline": {
      await closeAssignment(companyId, s, "ctx" in p && p.ctx.driverId === String(s.driverId) ? "declined" : "cancelled", reason);
      extra.previousDriverId = String(s.driverId);
      s.driverId = null; s.vehicleId = null; s.assignmentId = null;
      await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { active: false, endedAt: at });
      break;
    }
    case "pickup":
      if (s.originWarehouseId) await consume(companyId, await itemsOf(companyId, s._id), s._id, by, opts.scannedCode);
      s.pickedUpAt = at;
      break;
    case "deliver":
      s.deliveredAt = at;
      s.delayed = s.promisedBy ? at > s.promisedBy : false;
      await finishTracking(companyId, s, at);
      await closeAssignment(companyId, s, "completed");
      break;
    case "fail_attempt": {
      s.attempts += 1;
      extra.attempt = s.attempts;
      break;
    }
    case "reschedule":
      s.nextAttemptAt = (opts.data?.nextAttemptAt as Date | undefined) ?? null;
      await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { arrivalAlerted: false });
      break;
    case "returned":
      if (s.originWarehouseId) await restock(companyId, await itemsOf(companyId, s._id), s._id, by, "return", reason ?? "Returned to sender");
      await finishTracking(companyId, s, at);
      await closeAssignment(companyId, s, "completed");
      break;
    case "damaged":
    case "lost":
      await finishTracking(companyId, s, at);
      await closeAssignment(companyId, s, "cancelled", reason);
      break;
  }

  if (rule.exception) s.exception = { type: rule.exception, reason, at };
  else if (["resume", "reschedule", "deliver"].includes(action)) s.exception = undefined as any;
  s.status = rule.to;
  await s.save();
  await recordEvent(companyId, s._id, actor, {
    type: rule.exception ? "exception" : "status", from, to: rule.to, reason, at, location: opts.location, data: { action, ...extra, ...opts.data },
  });

  // Too many failed attempts: send it back automatically.
  if (action === "fail_attempt" && s.attempts >= (company?.settings?.maxDeliveryAttempts ?? 3)) {
    await transition({ system: { userId: "000000000000000000000000", name: "System", role: "system" }, companyId }, s, "return", { reason: `Delivery failed ${s.attempts} times` });
  }
  return s;
}

async function closeAssignment(companyId: string, s: ShipmentDoc, status: "cancelled" | "declined" | "completed" | "reassigned", reason?: string) {
  if (!s.assignmentId) return;
  await DriverAssignment.updateOne({ companyId, _id: s.assignmentId }, { status, reason, respondedAt: new Date() });
  if (s.vehicleId) await releaseVehicleIfIdle(companyId, String(s.vehicleId), String(s._id));
}

async function finishTracking(companyId: string, s: ShipmentDoc, at: Date) {
  await ShipmentTracking.updateOne({ companyId, shipmentId: s._id }, { active: false, endedAt: at, eta: null });
}

/** Frees the vehicle once it carries no other active shipment. */
export async function releaseVehicleIfIdle(companyId: string, vehicleId: string, exceptShipmentId?: string) {
  const busy = await Shipment.countDocuments({ companyId, vehicleId, status: { $in: ACTIVE }, ...(exceptShipmentId ? { _id: { $ne: exceptShipmentId } } : {}) });
  if (!busy) await Vehicle.updateOne({ companyId, _id: vehicleId, status: "in_use" }, { status: "available", currentDriverId: null });
}

/** POD must be close to the drop-off address; deliveries far away are flagged for review. */
export function podDistance(s: ShipmentDoc, at: LatLng | null | undefined, maxM: number) {
  const target = fromPoint(s.dropoff!.location as any);
  if (!at || !target) return { distanceM: null, flagged: !at };
  const m = Math.round(haversineKm(at, target) * 1000);
  return { distanceM: m, flagged: m > maxM };
}
export { toPoint };
