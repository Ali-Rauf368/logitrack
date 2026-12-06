import mongoose, { Schema } from "mongoose";
import { tenantKey, tenantPlugin } from "../../infra/db";

const driverSchema = new Schema({
  companyId: tenantKey,
  userId: { type: Schema.Types.ObjectId, ref: "User" },
  name: { type: String, required: true },
  phone: String,
  email: String,
  employeeNo: String,
  status: { type: String, enum: ["active", "on_leave", "suspended", "terminated"], default: "active" },
  homeWarehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
  hiredAt: Date,
  rating: { type: Number, default: 5 },
}, { timestamps: true });
driverSchema.plugin(tenantPlugin);
driverSchema.index({ companyId: 1, status: 1 });
export const Driver = mongoose.model("Driver", driverSchema, "drivers");

/** Licence classes, ordered: a higher class also covers vehicles needing a lower one (simplified EU scheme). */
export const LICENSE_CLASSES = ["AM", "B", "C1", "C", "CE"] as const;
const licenseSchema = new Schema({
  companyId: tenantKey,
  driverId: { type: Schema.Types.ObjectId, ref: "Driver", required: true },
  number: { type: String, required: true },
  classes: [{ type: String, enum: LICENSE_CLASSES }],
  country: { type: String, default: "DE" },
  issuedAt: Date,
  expiresAt: { type: Date, required: true },
  fileKey: String,
  verified: { type: Boolean, default: false },
}, { timestamps: true });
licenseSchema.plugin(tenantPlugin);
licenseSchema.index({ companyId: 1, driverId: 1 });
licenseSchema.index({ companyId: 1, expiresAt: 1 });
export const DriverLicense = mongoose.model("DriverLicense", licenseSchema, "driver_licenses");

const shiftSchema = new Schema({
  companyId: tenantKey,
  driverId: { type: Schema.Types.ObjectId, ref: "Driver", required: true },
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  status: { type: String, enum: ["planned", "active", "completed", "missed", "cancelled"], default: "planned" },
  clockInAt: Date,
  clockOutAt: Date,
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle" },
  notes: String,
}, { timestamps: true });
shiftSchema.plugin(tenantPlugin);
shiftSchema.index({ companyId: 1, driverId: 1, start: 1 });
shiftSchema.index({ companyId: 1, start: 1, end: 1 });
export const DriverShift = mongoose.model("DriverShift", shiftSchema, "driver_shifts");

const assignmentSchema = new Schema({
  companyId: tenantKey,
  driverId: { type: Schema.Types.ObjectId, ref: "Driver", required: true },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", required: true },
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true },
  routeId: { type: Schema.Types.ObjectId, ref: "Route" },
  status: { type: String, enum: ["offered", "accepted", "declined", "cancelled", "reassigned", "completed"], default: "offered" },
  assignedBy: String,
  respondedAt: Date,
  reason: String,
  scheduledFor: Date,
}, { timestamps: true });
assignmentSchema.plugin(tenantPlugin);
assignmentSchema.index({ companyId: 1, driverId: 1, status: 1 });
assignmentSchema.index({ companyId: 1, shipmentId: 1 });
assignmentSchema.index({ companyId: 1, vehicleId: 1, status: 1 });
export const DriverAssignment = mongoose.model("DriverAssignment", assignmentSchema, "driver_assignments");
