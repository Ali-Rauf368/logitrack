import mongoose, { Schema } from "mongoose";
import { pointSchema, tenantKey, tenantPlugin } from "../../infra/db";

export const VEHICLE_TYPES = { van: "B", small_truck: "C1", truck: "C", semi: "CE", bike: "AM" } as const; // required licence class

const vehicleSchema = new Schema({
  companyId: tenantKey,
  plate: { type: String, required: true, uppercase: true, trim: true },
  vin: String,
  make: String,
  model: String,
  year: Number,
  type: { type: String, enum: Object.keys(VEHICLE_TYPES), required: true },
  capacityKg: { type: Number, required: true },
  capacityM3: { type: Number, default: 0 },
  fuelType: { type: String, enum: ["diesel", "petrol", "electric", "hybrid"], default: "diesel" },
  /** Expected consumption, litres (or kWh) per 100 km; fuel records compare against it. */
  consumptionPer100: { type: Number, default: 10 },
  odometerKm: { type: Number, default: 0 },
  status: { type: String, enum: ["available", "in_use", "maintenance", "out_of_service", "retired"], default: "available" },
  homeWarehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
  currentDriverId: { type: Schema.Types.ObjectId, ref: "Driver", default: null },
  lastLocation: { type: pointSchema, default: undefined },
  lastLocationAt: Date,
  /** Geofences the vehicle is currently inside, to detect enter/exit transitions. */
  insideGeofences: [{ type: Schema.Types.ObjectId }],
}, { timestamps: true });
vehicleSchema.plugin(tenantPlugin);
vehicleSchema.index({ companyId: 1, plate: 1 }, { unique: true });
vehicleSchema.index({ companyId: 1, status: 1 });
vehicleSchema.index({ lastLocation: "2dsphere" });
export const Vehicle = mongoose.model("Vehicle", vehicleSchema, "vehicles");

export const BLOCKING_DOCS = ["registration", "insurance", "inspection"];
const docSchema = new Schema({
  companyId: tenantKey,
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", required: true },
  type: { type: String, enum: ["registration", "insurance", "inspection", "emissions", "permit", "other"], required: true },
  number: String,
  issuedAt: Date,
  expiresAt: Date,
  fileKey: String,
  notes: String,
}, { timestamps: true });
docSchema.plugin(tenantPlugin);
docSchema.index({ companyId: 1, vehicleId: 1 });
docSchema.index({ companyId: 1, expiresAt: 1 });
export const VehicleDocument = mongoose.model("VehicleDocument", docSchema, "vehicle_documents");

const maintenanceSchema = new Schema({
  companyId: tenantKey,
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", required: true },
  kind: { type: String, enum: ["service", "inspection", "tyres", "repair", "breakdown"], required: true },
  description: String,
  status: { type: String, enum: ["scheduled", "in_progress", "completed", "cancelled"], default: "scheduled" },
  dueDate: Date,
  dueOdometerKm: Number,
  startedAt: Date,
  completedAt: Date,
  cost: { type: Number, default: 0 },
  vendor: String,
  /** Breakdowns reported from the road link to the shipments that were put on hold. */
  reportedBy: String,
  location: { type: pointSchema, default: undefined },
}, { timestamps: true });
maintenanceSchema.plugin(tenantPlugin);
maintenanceSchema.index({ companyId: 1, vehicleId: 1, status: 1 });
maintenanceSchema.index({ companyId: 1, status: 1, dueDate: 1 });
export const VehicleMaintenance = mongoose.model("VehicleMaintenance", maintenanceSchema, "vehicle_maintenance");

const fuelSchema = new Schema({
  companyId: tenantKey,
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", required: true },
  driverId: { type: Schema.Types.ObjectId, ref: "Driver" },
  at: { type: Date, default: Date.now },
  liters: { type: Number, required: true },
  pricePerLiter: { type: Number, required: true },
  total: { type: Number, required: true },
  odometerKm: { type: Number, required: true },
  station: String,
  fullTank: { type: Boolean, default: true },
  receiptKey: String,
}, { timestamps: true });
fuelSchema.plugin(tenantPlugin);
fuelSchema.index({ companyId: 1, vehicleId: 1, at: -1 });
fuelSchema.index({ companyId: 1, at: -1 });
export const FuelRecord = mongoose.model("FuelRecord", fuelSchema, "fuel_records");
