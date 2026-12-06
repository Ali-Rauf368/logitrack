import type { Actor } from "../../core/auth";
import { unprocessable } from "../../core/errors";
import { StockMovement, WarehouseInventory } from "./models";

type By = Pick<Actor, "userId" | "name">;
interface Line { inventoryId?: unknown; quantity: number; sku?: string | null }

/** Atomic stock changes: each is one conditional update, so concurrent bookings can't oversell. */
export async function allocate(companyId: string, lines: Line[], shipmentId: unknown, by: By) {
  for (const l of lines) {
    const row = await WarehouseInventory.findOneAndUpdate(
      { companyId, _id: l.inventoryId, $expr: { $gte: [{ $subtract: ["$onHand", "$allocated"] }, l.quantity] } },
      { $inc: { allocated: l.quantity } }, { new: true },
    );
    if (!row) throw unprocessable(`Not enough stock available for ${l.sku ?? "an item"}`, "insufficient_stock");
    await StockMovement.create([{ companyId, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type: "allocate", quantity: 0, onHandAfter: row.onHand, allocatedAfter: row.allocated, shipmentId, reason: `Allocated ${l.quantity}`, by }]);
  }
}

export async function release(companyId: string, lines: Line[], shipmentId: unknown, by: By, reason: string) {
  for (const l of lines) {
    const row = await WarehouseInventory.findOneAndUpdate({ companyId, _id: l.inventoryId, allocated: { $gte: l.quantity } }, { $inc: { allocated: -l.quantity } }, { new: true });
    if (row) await StockMovement.create([{ companyId, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type: "release", quantity: 0, onHandAfter: row.onHand, allocatedAfter: row.allocated, shipmentId, reason, by }]);
  }
}

/** Goods leave the warehouse with the driver: on-hand and allocation both drop. */
export async function consume(companyId: string, lines: Line[], shipmentId: unknown, by: By, scannedCode?: string) {
  for (const l of lines) {
    const row = await WarehouseInventory.findOneAndUpdate({ companyId, _id: l.inventoryId, allocated: { $gte: l.quantity }, onHand: { $gte: l.quantity } }, { $inc: { onHand: -l.quantity, allocated: -l.quantity } }, { new: true });
    if (!row) throw unprocessable(`Stock for ${l.sku ?? "an item"} is no longer allocated to this shipment`, "stock_mismatch");
    await StockMovement.create([{ companyId, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type: "outbound", quantity: -l.quantity, onHandAfter: row.onHand, allocatedAfter: row.allocated, shipmentId, scannedCode, by }]);
  }
}

export async function restock(companyId: string, lines: Line[], shipmentId: unknown, by: By, type: "return" | "inbound", reason?: string) {
  for (const l of lines) {
    const row = await WarehouseInventory.findOneAndUpdate({ companyId, _id: l.inventoryId }, { $inc: { onHand: l.quantity } }, { new: true });
    if (row) await StockMovement.create([{ companyId, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type, quantity: l.quantity, onHandAfter: row.onHand, allocatedAfter: row.allocated, shipmentId, reason, by }]);
  }
}
