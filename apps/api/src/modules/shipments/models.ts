import mongoose, { Schema } from "mongoose";
import { pointSchema, tenantKey, tenantPlugin } from "../../infra/db";
import { addressSchema } from "../customers/models";

export const STATUSES = [
  "requested", "approved", "rejected", "assigned", "accepted", "picked_up", "in_transit", "on_hold",
  "out_for_delivery", "failed_attempt", "delivered", "returning", "returned", "cancelled", "damaged", "lost",
] as const;
export type Status = (typeof STATUSES)[number];
export const ACTIVE: Status[] = ["accepted", "picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning"];
export const FINAL: Status[] = ["delivered", "returned", "rejected", "cancelled", "damaged", "lost"];

const priceSchema = new Schema({
  currency: String, distanceKm: Number, chargeableKg: Number, base: Number, distance: Number, weight: Number,
  serviceMultiplier: Number, fuelSurcharge: Number, discount: Number, net: Number, tax: Number, total: Number,
}, { _id: false });

const shipmentSchema = new Schema({
  companyId: tenantKey,
  trackingCode: { type: String, required: true, unique: true },
  reference: String,
  customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
  createdBy: { userId: String, name: String },
  serviceLevel: { type: String, enum: ["standard", "express", "same_day"], default: "standard" },
  status: { type: String, enum: STATUSES, default: "requested" },
  pickup: { type: addressSchema, required: true },
  dropoff: { type: addressSchema, required: true },
  pickupWindow: { from: Date, to: Date },
  /** Shipped from stock held in one of our warehouses (stock is allocated on approval). */
  originWarehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
  /** Inbound shipment: delivered into one of our warehouses and received into stock there. */
  destinationWarehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
  weightKg: Number,
  volumeM3: Number,
  packages: Number,
  distanceKm: Number,
  durationMin: Number,
  price: priceSchema,
  promisedBy: Date,
  driverId: { type: Schema.Types.ObjectId, ref: "Driver", default: null },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", default: null },
  routeId: { type: Schema.Types.ObjectId, ref: "Route", default: null },
  assignmentId: { type: Schema.Types.ObjectId, ref: "DriverAssignment", default: null },
  eta: Date,
  delayed: { type: Boolean, default: false },
  delayMinutes: { type: Number, default: 0 },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: Date,
  exception: { type: { type: String }, reason: String, at: Date },
  damage: { severity: { type: String, enum: ["minor", "major", "total"] }, description: String, photoKey: String, reportedAt: Date },
  pod: {
    recipientName: String, signatureKey: String, photoKey: String, notes: String, at: Date,
    location: { type: pointSchema, default: undefined }, distanceFromDropoffM: Number, flagged: Boolean,
  },
  invoiceId: { type: Schema.Types.ObjectId, ref: "Invoice", default: null },
  invoiced: { type: Boolean, default: false },
  pickedUpAt: Date,
  deliveredAt: Date,
  addressChanges: { type: Number, default: 0 },
  /** Inbound shipments: when the goods were received into the destination warehouse's stock. */
  stockReceivedAt: Date,
}, { timestamps: true, optimisticConcurrency: true });
shipmentSchema.plugin(tenantPlugin);
shipmentSchema.index({ companyId: 1, status: 1, createdAt: -1 });
shipmentSchema.index({ companyId: 1, customerId: 1, createdAt: -1 });
shipmentSchema.index({ companyId: 1, driverId: 1, status: 1 });
shipmentSchema.index({ companyId: 1, routeId: 1 });
shipmentSchema.index({ companyId: 1, delayed: 1, status: 1 });
shipmentSchema.index({ companyId: 1, invoiced: 1, status: 1, deliveredAt: 1 });
shipmentSchema.index({ "dropoff.location": "2dsphere" });
export const Shipment = mongoose.model("Shipment", shipmentSchema, "shipments");
export type ShipmentDoc = InstanceType<typeof Shipment>;

const itemSchema = new Schema({
  companyId: tenantKey,
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true },
  description: { type: String, required: true },
  sku: String,
  inventoryId: { type: Schema.Types.ObjectId, ref: "WarehouseInventory" },
  quantity: { type: Number, default: 1, min: 1 },
  weightKg: { type: Number, required: true },
  lengthCm: Number, widthCm: Number, heightCm: Number,
  declaredValue: Number,
  fragile: Boolean,
});
itemSchema.plugin(tenantPlugin);
itemSchema.index({ companyId: 1, shipmentId: 1 });
export const ShipmentItem = mongoose.model("ShipmentItem", itemSchema, "shipment_items");

/**
 * Append-only history: every status change, exception, address change, delay and geofence
 * alert, with who did it, when and why. Also the outbox: `published` flips once the event
 * has been handed to the job queue, and a sweeper re-publishes anything left behind.
 */
const eventSchema = new Schema({
  companyId: tenantKey,
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true },
  type: { type: String, enum: ["status", "exception", "address_change", "delay", "eta", "arrival", "geofence", "assignment", "note", "payment"], required: true },
  from: String,
  to: String,
  reason: String,
  data: Schema.Types.Mixed,
  actor: { userId: String, name: String, role: String },
  /** When it happened (offline driver updates keep the device time); `createdAt` is when we recorded it. */
  at: { type: Date, default: Date.now },
  location: { type: pointSchema, default: undefined },
  published: { type: Boolean, default: false },
}, { timestamps: { createdAt: true, updatedAt: false } });
eventSchema.plugin(tenantPlugin);
eventSchema.index({ companyId: 1, shipmentId: 1, at: 1 });
eventSchema.index({ published: 1, createdAt: 1 });
export const ShipmentEvent = mongoose.model("ShipmentEvent", eventSchema, "shipment_events");

/** Live tracking state, one per shipment once a driver accepts it. */
const trackingSchema = new Schema({
  companyId: tenantKey,
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true },
  driverId: { type: Schema.Types.ObjectId, ref: "Driver" },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle" },
  active: { type: Boolean, default: true },
  location: { type: pointSchema, default: undefined },
  speedKmh: Number,
  heading: Number,
  updatedAt: Date,
  distanceRemainingKm: Number,
  eta: Date,
  arrivalAlerted: { type: Boolean, default: false },
  traveledKm: { type: Number, default: 0 },
  points: { type: Number, default: 0 },
  startedAt: Date,
  endedAt: Date,
});
trackingSchema.plugin(tenantPlugin);
trackingSchema.index({ companyId: 1, shipmentId: 1 }, { unique: true });
trackingSchema.index({ companyId: 1, active: 1 });
trackingSchema.index({ location: "2dsphere" });
export const ShipmentTracking = mongoose.model("ShipmentTracking", trackingSchema, "shipment_tracking");
