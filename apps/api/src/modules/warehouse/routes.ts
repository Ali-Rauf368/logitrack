import { Router } from "express";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, cid, requirePerm } from "../../core/auth";
import { notFound } from "../../core/errors";
import { body, idParam, query, zAddress, zId, zLatLng } from "../../core/http";
import { oid, toPoint, tx } from "../../infra/db";
import { Customer } from "../customers/models";
import { Shipment } from "../shipments/models";
import { addr } from "../shipments/service";
import { Geofence } from "../tracking/models";
import { circlePolygon } from "../tracking/service";
import { StockMovement, Warehouse, WarehouseInventory } from "./models";
import { adjustStock, receiveShipment, receiveStock, scan, transferStock } from "./service";

export const warehouseRoutes = Router();

warehouseRoutes.get("/", async (req, res) => {
  const companyId = cid(req);
  const warehouses = await Warehouse.find({ companyId }).sort({ code: 1 });
  if (req.ctx.customerId) return res.json({ warehouses: warehouses.map((w) => ({ _id: w._id, code: w.code, name: w.name, address: w.address })) });
  const [stock, inbound, outbound] = await Promise.all([
    WarehouseInventory.aggregate([{ $match: { companyId: oid(companyId) } }, { $group: { _id: "$warehouseId", skus: { $sum: 1 }, units: { $sum: "$onHand" }, allocated: { $sum: "$allocated" }, low: { $sum: { $cond: [{ $lte: [{ $subtract: ["$onHand", "$allocated"] }, "$reorderLevel"] }, 1, 0] } } } }]),
    Shipment.aggregate([{ $match: { companyId: oid(companyId), destinationWarehouseId: { $ne: null }, stockReceivedAt: null, status: { $nin: ["cancelled", "rejected", "lost", "damaged", "returned"] } } }, { $group: { _id: "$destinationWarehouseId", n: { $sum: 1 } } }]),
    Shipment.aggregate([{ $match: { companyId: oid(companyId), originWarehouseId: { $ne: null }, status: { $in: ["approved", "assigned", "accepted"] } } }, { $group: { _id: "$originWarehouseId", n: { $sum: 1 } } }]),
  ]);
  const f = (rows: any[], id: unknown) => rows.find((r) => String(r._id) === String(id));
  res.json({ warehouses: warehouses.map((w) => ({ ...w.toJSON(), stock: f(stock, w._id) ?? { skus: 0, units: 0, allocated: 0, low: 0 }, inboundPending: f(inbound, w._id)?.n ?? 0, outboundPending: f(outbound, w._id)?.n ?? 0 })) });
});

warehouseRoutes.post("/", requirePerm("warehouse.manage"), async (req, res) => {
  const b = body(req, z.object({ code: z.string().min(2).max(10), name: z.string().min(2).max(80), address: zAddress, capacityPallets: z.number().int().min(0).default(0), isDepot: z.boolean().default(true), geofenceRadiusM: z.number().min(50).max(5000).default(300) }));
  const companyId = cid(req);
  const w = await tx(async () => {
    const [w] = await Warehouse.create([{ companyId, code: b.code, name: b.name, address: addr(b.address), location: toPoint(b.address.location), capacityPallets: b.capacityPallets, isDepot: b.isDepot }]);
    await Geofence.create([{ companyId, name: `${b.name} yard`, kind: "depot", area: circlePolygon(b.address.location, b.geofenceRadiusM), center: toPoint(b.address.location), radiusM: b.geofenceRadiusM, warehouseId: w._id, alertOnEnter: false, alertOnExit: false }]);
    await audit(companyId, actor(req.ctx), "warehouse.created", { type: "warehouse", id: w._id }, { code: b.code });
    return w;
  });
  res.status(201).json(w);
});

warehouseRoutes.get("/inventory", requirePerm("warehouse.read"), async (req, res) => {
  const q = query(req, z.object({ warehouseId: zId.optional(), customerId: zId.optional(), q: z.string().max(60).optional(), low: z.enum(["true"]).optional() }));
  const f: Record<string, unknown> = { companyId: cid(req) };
  if (q.warehouseId) f.warehouseId = q.warehouseId;
  if (q.customerId) f.customerId = q.customerId;
  if (q.q) { const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); f.$or = [{ sku: rx }, { barcode: rx }, { description: rx }]; }
  if (q.low) f.$expr = { $lte: [{ $subtract: ["$onHand", "$allocated"] }, "$reorderLevel"] };
  const rows = await WarehouseInventory.find(f).sort({ sku: 1 }).limit(500);
  const customers = await Customer.find({ companyId: cid(req), _id: { $in: rows.map((r) => r.customerId) } }, { name: 1, code: 1 });
  res.json({ inventory: rows.map((r) => ({ ...r.toJSON(), available: r.onHand - r.allocated, customer: customers.find((c) => String(c._id) === String(r.customerId)) })) });
});

/** Customers see the stock we hold for them. */
warehouseRoutes.get("/my-stock", async (req, res) => {
  if (!req.ctx.customerId) throw notFound("Customer account");
  const rows = await WarehouseInventory.find({ companyId: cid(req), customerId: req.ctx.customerId }).sort({ sku: 1 });
  res.json({ inventory: rows.map((r) => ({ _id: r._id, warehouseId: r.warehouseId, sku: r.sku, description: r.description, onHand: r.onHand, allocated: r.allocated, available: r.onHand - r.allocated, unitWeightKg: r.unitWeightKg })) });
});

warehouseRoutes.post("/receive", requirePerm("warehouse.manage"), async (req, res) => {
  const b = body(req, z.object({ warehouseId: zId, customerId: zId, sku: z.string().min(1).max(60), barcode: z.string().max(80).optional(), description: z.string().max(200).optional(), quantity: z.number().int().positive().max(1_000_000), unitWeightKg: z.number().positive().optional(), bin: z.string().max(20).optional(), reference: z.string().max(80).optional() }));
  res.status(201).json(await receiveStock(req.ctx, b));
});
warehouseRoutes.post("/inventory/:id/adjust", requirePerm("warehouse.manage"), async (req, res) => {
  const b = body(req, z.object({ delta: z.number().int().refine((n) => n !== 0, "can't be 0"), reason: z.string().min(3).max(200) }));
  res.json(await adjustStock(req.ctx, idParam(req), b.delta, b.reason));
});
warehouseRoutes.patch("/inventory/:id", requirePerm("warehouse.manage"), async (req, res) => {
  const b = body(req, z.object({ reorderLevel: z.number().int().min(0).optional(), bin: z.string().max(20).optional(), description: z.string().max(200).optional() }));
  const r = await WarehouseInventory.findOneAndUpdate({ companyId: cid(req), _id: idParam(req) }, b, { new: true });
  if (!r) throw notFound("Stock item");
  res.json(r);
});
warehouseRoutes.post("/inventory/:id/transfer", requirePerm("warehouse.manage"), async (req, res) => {
  const b = body(req, z.object({ toWarehouseId: zId, quantity: z.number().int().positive() }));
  res.json(await transferStock(req.ctx, idParam(req), b.toWarehouseId, b.quantity));
});

warehouseRoutes.get("/movements", requirePerm("warehouse.read"), async (req, res) => {
  const q = query(req, z.object({ warehouseId: zId.optional(), inventoryId: zId.optional(), type: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }));
  const f: Record<string, unknown> = { companyId: cid(req) };
  if (q.warehouseId) f.warehouseId = q.warehouseId;
  if (q.inventoryId) f.inventoryId = q.inventoryId;
  if (q.type) f.type = q.type;
  const rows = await StockMovement.find(f).sort({ at: -1 }).limit(q.limit);
  const ships = await Shipment.find({ companyId: cid(req), _id: { $in: rows.filter((r) => r.shipmentId).map((r) => r.shipmentId) } }, { trackingCode: 1 });
  res.json({ movements: rows.map((r) => ({ ...r.toJSON(), trackingCode: ships.find((s) => String(s._id) === String(r.shipmentId))?.trackingCode })) });
});

/** Inbound and outbound queues for a warehouse. */
warehouseRoutes.get("/:id/queue", requirePerm("warehouse.read"), async (req, res) => {
  const companyId = cid(req), id = idParam(req);
  const [inbound, outbound] = await Promise.all([
    Shipment.find({ companyId, destinationWarehouseId: id, stockReceivedAt: null, status: { $nin: ["cancelled", "rejected", "lost", "damaged", "returned"] } }).sort({ eta: 1, createdAt: 1 }),
    Shipment.find({ companyId, originWarehouseId: id, status: { $in: ["approved", "assigned", "accepted", "returning"] } }).sort({ createdAt: 1 }),
  ]);
  res.json({ inbound, outbound });
});

warehouseRoutes.post("/scan", requirePerm("warehouse.read"), async (req, res) => {
  const b = body(req, z.object({ code: z.string().min(1).max(200), warehouseId: zId.optional(), action: z.enum(["pickup", "receive", "returned"]).optional() }));
  res.json(await scan(req.ctx, b.code, b.warehouseId, b.action));
});

warehouseRoutes.post("/shipments/:id/receive", requirePerm("warehouse.manage"), async (req, res) => {
  res.json(await receiveShipment(req.ctx, idParam(req)));
});

export { zLatLng };
