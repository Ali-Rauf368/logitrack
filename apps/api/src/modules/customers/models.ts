import mongoose, { Schema } from "mongoose";
import { tenantKey, tenantPlugin } from "../../infra/db";

const addressSchema = new Schema({
  line1: String, city: String, postcode: String, country: { type: String, default: "DE" },
  location: { type: { type: String, enum: ["Point"], default: "Point" }, coordinates: [Number] },
  contactName: String, contactPhone: String, notes: String,
}, { _id: false });

const customerSchema = new Schema({
  companyId: tenantKey,
  name: { type: String, required: true },
  code: { type: String, required: true },
  email: String,
  phone: String,
  vatId: String,
  billingAddress: addressSchema,
  defaultPickup: addressSchema,
  /** per_shipment: invoiced on delivery. monthly: one consolidated invoice per month. */
  billingMode: { type: String, enum: ["per_shipment", "monthly"], default: "per_shipment" },
  paymentTermsDays: { type: Number, default: 14 },
  creditLimit: { type: Number, default: 5000 },
  /** Set after repeated failed payments: new bookings are refused until it's cleared. */
  creditHold: { type: Boolean, default: false },
  creditHoldReason: String,
  failedPayments: { type: Number, default: 0 },
  status: { type: String, enum: ["active", "inactive"], default: "active" },
  /** Customer-specific discount on the tariff. */
  discountPct: { type: Number, default: 0 },
}, { timestamps: true });
customerSchema.plugin(tenantPlugin);
customerSchema.index({ companyId: 1, code: 1 }, { unique: true });
customerSchema.index({ companyId: 1, name: 1 });
export const Customer = mongoose.model("Customer", customerSchema, "customers");
export { addressSchema };
