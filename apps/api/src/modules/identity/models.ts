import mongoose, { Schema, type InferSchemaType, type HydratedDocument } from "mongoose";
import { tenantKey, tenantPlugin } from "../../infra/db";

const userSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true },
  passwordHash: { type: String, required: true },
  isSuperAdmin: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  lastLoginAt: Date,
}, { timestamps: true });
export const User = mongoose.model("User", userSchema, "users");
export type UserDoc = HydratedDocument<InferSchemaType<typeof userSchema>>;

const tariffSchema = new Schema({
  currency: { type: String, default: "EUR" },
  baseFee: { type: Number, default: 12 },
  perKm: { type: Number, default: 0.9 },
  perKg: { type: Number, default: 0.35 },
  volumetricDivisor: { type: Number, default: 5000 },
  serviceMultipliers: { standard: { type: Number, default: 1 }, express: { type: Number, default: 1.5 }, same_day: { type: Number, default: 2.2 } },
  serviceHours: { standard: { type: Number, default: 72 }, express: { type: Number, default: 24 }, same_day: { type: Number, default: 8 } },
  fuelSurchargePct: { type: Number, default: 0.08 },
  taxRate: { type: Number, default: 0.19 },
  minimumCharge: { type: Number, default: 15 },
}, { _id: false });

const companySchema = new Schema({
  name: { type: String, required: true },
  slug: { type: String, required: true, unique: true },
  status: { type: String, enum: ["active", "suspended"], default: "active" },
  plan: { type: String, enum: ["starter", "growth", "enterprise"], default: "growth" },
  country: { type: String, default: "DE" },
  timezone: { type: String, default: "Europe/Berlin" },
  tariff: { type: tariffSchema, default: () => ({}) },
  settings: {
    maxDeliveryAttempts: { type: Number, default: 3 },
    podMaxDistanceM: { type: Number, default: 250 },
    arrivalAlertM: { type: Number, default: 800 },
    fuelPricePerLiter: { type: Number, default: 1.72 },
    paymentTermsDays: { type: Number, default: 14 },
    maxFailedPayments: { type: Number, default: 3 },
  },
}, { timestamps: true });
export const Company = mongoose.model("Company", companySchema, "companies");
export type CompanyDoc = HydratedDocument<InferSchemaType<typeof companySchema>>;

const permissionSchema = new Schema({ _id: String, module: String, description: String });
export const PermissionModel = mongoose.model("Permission", permissionSchema, "permissions");

const roleSchema = new Schema({
  companyId: tenantKey,
  key: { type: String, required: true },
  name: { type: String, required: true },
  description: String,
  builtin: { type: Boolean, default: false },
  permissions: [String],
}, { timestamps: true });
roleSchema.plugin(tenantPlugin);
roleSchema.index({ companyId: 1, key: 1 }, { unique: true });
export const Role = mongoose.model("Role", roleSchema, "roles");

const memberSchema = new Schema({
  companyId: tenantKey,
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  roleKey: { type: String, required: true },
  /** Set for drivers and customer users: their records limit what they can see. */
  driverId: { type: Schema.Types.ObjectId, ref: "Driver" },
  customerId: { type: Schema.Types.ObjectId, ref: "Customer" },
  status: { type: String, enum: ["active", "disabled"], default: "active" },
  lastSeenAt: Date,
}, { timestamps: true });
memberSchema.plugin(tenantPlugin);
memberSchema.index({ companyId: 1, userId: 1 }, { unique: true });
memberSchema.index({ userId: 1 });
export const CompanyMember = mongoose.model("CompanyMember", memberSchema, "company_members");

/** Rotating refresh tokens. Reusing a rotated token revokes its whole family (stolen-token detection). */
const refreshSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  companyId: { type: Schema.Types.ObjectId },
  family: { type: String, required: true, index: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  replacedBy: String,
  userAgent: String,
  ip: String,
}, { timestamps: true });
refreshSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const RefreshToken = mongoose.model("RefreshToken", refreshSchema, "refresh_tokens");
