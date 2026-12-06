import mongoose, { Schema } from "mongoose";
import { pointSchema, tenantKey, tenantPlugin } from "../../infra/db";

const routeSchema = new Schema({
  companyId: tenantKey,
  name: String,
  date: { type: Date, required: true },
  driverId: { type: Schema.Types.ObjectId, ref: "Driver", required: true },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", required: true },
  startWarehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
  startLocation: { type: pointSchema, required: true },
  departAt: { type: Date, required: true },
  status: { type: String, enum: ["planned", "in_progress", "completed", "cancelled"], default: "planned" },
  shipmentIds: [{ type: Schema.Types.ObjectId }],
  totalKm: Number,
  totalMin: Number,
  fuelLiters: Number,
  fuelCost: Number,
  /** Distance of the unoptimised order (stops in booking order), to show the saving. */
  naiveKm: Number,
  algorithm: String,
  distanceSource: String,
  createdBy: { userId: String, name: String },
}, { timestamps: true });
routeSchema.plugin(tenantPlugin);
routeSchema.index({ companyId: 1, date: -1 });
routeSchema.index({ companyId: 1, driverId: 1, status: 1 });
export const Route = mongoose.model("Route", routeSchema, "routes");

const stopSchema = new Schema({
  companyId: tenantKey,
  routeId: { type: Schema.Types.ObjectId, ref: "Route", required: true },
  sequence: { type: Number, required: true },
  kind: { type: String, enum: ["pickup", "delivery", "return_to_depot"], required: true },
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment" },
  location: { type: pointSchema, required: true },
  address: String,
  plannedArrival: Date,
  windowEnd: Date,
  legKm: Number,
  legMin: Number,
  serviceMin: { type: Number, default: 8 },
  status: { type: String, enum: ["pending", "arrived", "completed", "skipped", "failed"], default: "pending" },
  arrivedAt: Date,
  completedAt: Date,
});
stopSchema.plugin(tenantPlugin);
stopSchema.index({ companyId: 1, routeId: 1, sequence: 1 });
stopSchema.index({ companyId: 1, shipmentId: 1 });
export const RouteStop = mongoose.model("RouteStop", stopSchema, "route_stops");
