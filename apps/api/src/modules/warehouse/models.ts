import mongoose, { Schema } from "mongoose";
import { pointSchema, tenantKey, tenantPlugin } from "../../infra/db";
import { addressSchema } from "../customers/models";

const warehouseSchema = new Schema({
  companyId: tenantKey,
  code: { type: String, required: true, uppercase: true },
  name: { type: String, required: true },
  address: addressSchema,
  location: { type: pointSchema, required: true },
  capacityPallets: { type: Number, default: 0 },
  isDepot: { type: Boolean, default: true },
  active: { type: Boolean, default: true },
}, { timestamps: true });
warehouseSchema.plugin(tenantPlugin);
warehouseSchema.index({ companyId: 1, code: 1 }, { unique: true });
warehouseSchema.index({ location: "2dsphere" });
export const Warehouse = mongoose.model("Warehouse", warehouseSchema, "warehouses");

/** Stock held for customers (3PL): one row per warehouse, customer and SKU. available = onHand − allocated. */
const inventorySchema = new Schema({
  companyId: tenantKey,
  warehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse", required: true },
  customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
  sku: { type: String, required: true },
  barcode: { type: String, required: true },
  description: String,
  unitWeightKg: { type: Number, default: 1 },
  bin: String,
  onHand: { type: Number, default: 0, min: 0 },
  allocated: { type: Number, default: 0, min: 0 },
  reorderLevel: { type: Number, default: 0 },
}, { timestamps: true });
inventorySchema.plugin(tenantPlugin);
inventorySchema.index({ companyId: 1, warehouseId: 1, customerId: 1, sku: 1 }, { unique: true });
inventorySchema.index({ companyId: 1, barcode: 1 });
export const WarehouseInventory = mongoose.model("WarehouseInventory", inventorySchema, "warehouse_inventory");

const movementSchema = new Schema({
  companyId: tenantKey,
  warehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse", required: true },
  inventoryId: { type: Schema.Types.ObjectId, ref: "WarehouseInventory", required: true },
  sku: String,
  type: { type: String, enum: ["inbound", "outbound", "allocate", "release", "adjustment", "transfer_in", "transfer_out", "return"], required: true },
  /** Change to on-hand stock (allocations change only the allocated quantity). */
  quantity: { type: Number, required: true },
  onHandAfter: Number,
  allocatedAfter: Number,
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment" },
  reference: String,
  reason: String,
  scannedCode: String,
  by: { userId: String, name: String },
  at: { type: Date, default: Date.now },
});
movementSchema.plugin(tenantPlugin);
movementSchema.index({ companyId: 1, warehouseId: 1, at: -1 });
movementSchema.index({ companyId: 1, inventoryId: 1, at: -1 });
movementSchema.index({ companyId: 1, shipmentId: 1 });
export const StockMovement = mongoose.model("StockMovement", movementSchema, "stock_movements");
