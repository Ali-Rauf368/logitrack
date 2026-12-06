import mongoose, { Schema } from "mongoose";
import { pointSchema, tenantKey, tenantPlugin } from "../../infra/db";

/** Raw GPS history. Kept 90 days; route history and distance travelled are built from it. */
const gpsSchema = new Schema({
  companyId: tenantKey,
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle" },
  driverId: { type: Schema.Types.ObjectId, ref: "Driver" },
  shipmentIds: [{ type: Schema.Types.ObjectId }],
  location: { type: pointSchema, required: true },
  speedKmh: Number,
  heading: Number,
  accuracyM: Number,
  recordedAt: { type: Date, required: true },
  receivedAt: { type: Date, default: Date.now },
  source: { type: String, enum: ["device", "simulator", "offline_sync"], default: "device" },
});
gpsSchema.plugin(tenantPlugin);
gpsSchema.index({ location: "2dsphere" });
gpsSchema.index({ companyId: 1, vehicleId: 1, recordedAt: -1 });
gpsSchema.index({ companyId: 1, driverId: 1, recordedAt: -1 });
gpsSchema.index({ companyId: 1, shipmentIds: 1, recordedAt: 1 });
gpsSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 90 * 86400 });
export const GpsLocation = mongoose.model("GpsLocation", gpsSchema, "gps_locations");

const geofenceSchema = new Schema({
  companyId: tenantKey,
  name: { type: String, required: true },
  kind: { type: String, enum: ["depot", "customer_site", "restricted", "zone"], default: "zone" },
  /** GeoJSON polygon; circles are stored as polygons too. */
  area: {
    type: { type: String, enum: ["Polygon"], default: "Polygon" },
    coordinates: { type: [[[Number]]], required: true },
  },
  center: { type: pointSchema },
  radiusM: Number,
  alertOnEnter: { type: Boolean, default: true },
  alertOnExit: { type: Boolean, default: false },
  notifyRoles: { type: [String], default: ["dispatcher", "ops_manager"] },
  active: { type: Boolean, default: true },
  warehouseId: { type: Schema.Types.ObjectId, ref: "Warehouse" },
}, { timestamps: true });
geofenceSchema.plugin(tenantPlugin);
geofenceSchema.index({ area: "2dsphere" });
geofenceSchema.index({ companyId: 1, active: 1 });
export const Geofence = mongoose.model("Geofence", geofenceSchema, "geofences");
