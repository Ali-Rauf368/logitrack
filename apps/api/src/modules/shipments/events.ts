import type { Actor } from "../../core/auth";
import { afterCommit, toPoint, type LatLng } from "../../infra/db";
import { enqueue, every, registerJob } from "../../infra/queue";
import { ShipmentEvent } from "./models";

export interface EventInput {
  type: "status" | "exception" | "address_change" | "delay" | "eta" | "arrival" | "geofence" | "assignment" | "note" | "payment";
  from?: string; to?: string; reason?: string; data?: Record<string, unknown>; at?: Date; location?: LatLng | null;
}

/** Records an event (inside the caller's transaction) and publishes it to the job queue after commit. */
export async function recordEvent(companyId: string, shipmentId: unknown, actor: Actor, e: EventInput) {
  const [doc] = await ShipmentEvent.create([{
    companyId, shipmentId, actor, type: e.type, from: e.from, to: e.to, reason: e.reason, data: e.data,
    at: e.at ?? new Date(), location: e.location ? toPoint(e.location) : undefined,
  }]);
  afterCommit(() => publish(companyId, String(doc._id)));
  return doc;
}

async function publish(companyId: string, id: string) {
  await enqueue("shipment.event", { companyId, id }, { jobId: `se-${id}` });
  await ShipmentEvent.updateOne({ companyId, _id: id }, { published: true });
}

/** Outbox sweeper: anything committed but not handed to the queue (e.g. the process died in between) is published again. jobId dedupes. */
registerJob("outbox.sweep", async () => {
  const stale = await ShipmentEvent.find({ published: false, createdAt: { $lt: new Date(Date.now() - 30_000) } }, { companyId: 1 }).setOptions({ allTenants: true }).limit(500);
  for (const e of stale) await publish(String(e.companyId), String(e._id));
  return { republished: stale.length };
});
every("outbox.sweep", 60_000);
