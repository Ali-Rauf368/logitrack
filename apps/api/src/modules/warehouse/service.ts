import type { Ctx } from "../../core/auth";
import { can } from "../../core/auth";
import { notFound, unprocessable } from "../../core/errors";
import { tx } from "../../infra/db";
import { recordEvent } from "../shipments/events";
import { Shipment, ShipmentItem } from "../shipments/models";
import { availableActions, transition } from "../shipments/workflow";
import { StockMovement, Warehouse, WarehouseInventory } from "./models";

const by = (ctx: Ctx) => ({ userId: ctx.userId, name: ctx.name });

/** Goods received at a warehouse (inbound delivery or manual receipt). Creates the SKU row if new. */
export async function receiveStock(ctx: Ctx, input: { warehouseId: string; customerId: string; sku: string; barcode?: string; description?: string; quantity: number; unitWeightKg?: number; bin?: string; reference?: string; shipmentId?: string; scannedCode?: string }) {
  const companyId = ctx.companyId!;
  const w = await Warehouse.findOne({ companyId, _id: input.warehouseId });
  if (!w) throw notFound("Warehouse");
  return tx(async () => {
    const row = await WarehouseInventory.findOneAndUpdate(
      { companyId, warehouseId: w._id, customerId: input.customerId, sku: input.sku },
      { $inc: { onHand: input.quantity }, $setOnInsert: { barcode: input.barcode ?? input.sku, description: input.description ?? input.sku, unitWeightKg: input.unitWeightKg ?? 1 }, ...(input.bin ? { $set: { bin: input.bin } } : {}) },
      { upsert: true, new: true },
    );
    await StockMovement.create([{ companyId, warehouseId: w._id, inventoryId: row._id, sku: row.sku, type: "inbound", quantity: input.quantity, onHandAfter: row.onHand, allocatedAfter: row.allocated, shipmentId: input.shipmentId, reference: input.reference, scannedCode: input.scannedCode, by: by(ctx) }]);
    return row;
  });
}

export async function adjustStock(ctx: Ctx, inventoryId: string, delta: number, reason: string) {
  const companyId = ctx.companyId!;
  return tx(async () => {
    const row = await WarehouseInventory.findOneAndUpdate({ companyId, _id: inventoryId, $expr: { $gte: [{ $add: ["$onHand", delta] }, "$allocated"] } }, { $inc: { onHand: delta } }, { new: true });
    if (!row) throw unprocessable("Adjustment would leave less stock than is allocated to shipments", "below_allocated");
    await StockMovement.create([{ companyId, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type: "adjustment", quantity: delta, onHandAfter: row.onHand, allocatedAfter: row.allocated, reason, by: by(ctx) }]);
    return row;
  });
}

export async function transferStock(ctx: Ctx, inventoryId: string, toWarehouseId: string, quantity: number) {
  const companyId = ctx.companyId!;
  return tx(async () => {
    const src = await WarehouseInventory.findOneAndUpdate({ companyId, _id: inventoryId, $expr: { $gte: [{ $subtract: ["$onHand", "$allocated"] }, quantity] } }, { $inc: { onHand: -quantity } }, { new: true });
    if (!src) throw unprocessable("Not enough unallocated stock to transfer", "insufficient_stock");
    if (String(src.warehouseId) === toWarehouseId) throw unprocessable("Choose a different warehouse", "same_warehouse");
    const to = await Warehouse.findOne({ companyId, _id: toWarehouseId });
    if (!to) throw notFound("Warehouse");
    const dst = await WarehouseInventory.findOneAndUpdate({ companyId, warehouseId: to._id, customerId: src.customerId, sku: src.sku }, { $inc: { onHand: quantity }, $setOnInsert: { barcode: src.barcode, description: src.description, unitWeightKg: src.unitWeightKg } }, { upsert: true, new: true });
    const ref = `TR-${Date.now().toString(36).toUpperCase()}`;
    await StockMovement.create([
      { companyId, warehouseId: src.warehouseId, inventoryId: src._id, sku: src.sku, type: "transfer_out", quantity: -quantity, onHandAfter: src.onHand, allocatedAfter: src.allocated, reference: ref, by: by(ctx) },
      { companyId, warehouseId: dst.warehouseId, inventoryId: dst._id, sku: dst.sku, type: "transfer_in", quantity, onHandAfter: dst.onHand, allocatedAfter: dst.allocated, reference: ref, by: by(ctx) },
    ], { ordered: true });
    return { from: src, to: dst };
  });
}

/** Receives a delivered inbound shipment into the destination warehouse's stock (once). */
export async function receiveShipment(ctx: Ctx, shipmentId: string, scannedCode?: string) {
  const companyId = ctx.companyId!;
  return tx(async () => {
    const s = await Shipment.findOne({ companyId, _id: shipmentId });
    if (!s) throw notFound("Shipment");
    if (!s.destinationWarehouseId) throw unprocessable("This isn't an inbound warehouse shipment", "not_inbound");
    if (s.status !== "delivered") throw unprocessable("The shipment hasn't been delivered to the warehouse yet", "not_delivered");
    if (s.stockReceivedAt) throw unprocessable("Already received into stock", "already_received");
    const items = await ShipmentItem.find({ companyId, shipmentId: s._id });
    for (const i of items) await receiveStock(ctx, { warehouseId: String(s.destinationWarehouseId), customerId: String(s.customerId), sku: i.sku ?? i.description.slice(0, 40), description: i.description, quantity: i.quantity, unitWeightKg: i.weightKg, shipmentId: String(s._id), reference: s.trackingCode, scannedCode });
    s.stockReceivedAt = new Date();
    await s.save();
    await recordEvent(companyId, s._id, { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, { type: "note", reason: `Received into stock (${items.length} line${items.length === 1 ? "" : "s"})`, data: { action: "stock_received" } });
    return s;
  });
}

/**
 * Barcode / QR scan. A shipment label (QR with the tracking code) shows what can be done with it
 * here; a SKU barcode shows the stock row. With `action`, the scan also performs it
 * (confirm pickup from this warehouse, receive inbound, mark returned).
 */
export async function scan(ctx: Ctx, code: string, warehouseId?: string, action?: "pickup" | "receive" | "returned") {
  const companyId = ctx.companyId!;
  const trimmed = code.trim();
  const trackingCode = trimmed.replace(/^.*\/track\//, "").toUpperCase();
  const s = await Shipment.findOne({ companyId, trackingCode });
  if (s) {
    if (action === "pickup") {
      if (warehouseId && String(s.originWarehouseId) !== warehouseId) throw unprocessable("This shipment ships from another warehouse", "wrong_warehouse");
      await tx(async () => transition({ ctx }, (await Shipment.findOne({ companyId, _id: s._id }))!, "pickup", { scannedCode: trimmed, reason: "Handed to driver at the warehouse (scanned)" }));
    } else if (action === "receive") await receiveShipment(ctx, String(s._id), trimmed);
    else if (action === "returned") await tx(async () => transition({ ctx }, (await Shipment.findOne({ companyId, _id: s._id }))!, "returned", { scannedCode: trimmed, reason: "Returned goods received (scanned)" }));
    const fresh = (await Shipment.findOne({ companyId, _id: s._id }))!;
    const items = await ShipmentItem.find({ companyId, shipmentId: s._id });
    const options: string[] = [];
    if (can(ctx, "warehouse.manage")) {
      if (fresh.status === "accepted" && fresh.originWarehouseId && (!warehouseId || String(fresh.originWarehouseId) === warehouseId)) options.push("pickup");
      if (fresh.status === "delivered" && fresh.destinationWarehouseId && !fresh.stockReceivedAt) options.push("receive");
      if (fresh.status === "returning" && availableActions({ ctx }, fresh).includes("returned")) options.push("returned");
    }
    return { kind: "shipment" as const, shipment: fresh, items, options, performed: action ?? null };
  }
  const inv = await WarehouseInventory.find({ companyId, barcode: trimmed, ...(warehouseId ? { warehouseId } : {}) });
  if (inv.length) {
    const moves = await StockMovement.find({ companyId, inventoryId: { $in: inv.map((i) => i._id) } }).sort({ at: -1 }).limit(10);
    return { kind: "inventory" as const, inventory: inv, movements: moves, options: [] as string[], performed: null };
  }
  throw notFound(`Nothing matches "${trimmed}"`);
}
