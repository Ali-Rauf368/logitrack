import mongoose, { Schema } from "mongoose";
import { tenantKey, tenantPlugin } from "../../infra/db";

const lineSchema = new Schema({
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment" },
  description: String,
  quantity: { type: Number, default: 1 },
  unitPrice: Number,
  amount: Number,
}, { _id: false });

const invoiceSchema = new Schema({
  companyId: tenantKey,
  number: { type: String, required: true },
  customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
  kind: { type: String, enum: ["invoice", "credit_note"], default: "invoice" },
  /** Credit notes point at the invoice they reduce. */
  creditFor: { type: Schema.Types.ObjectId, ref: "Invoice" },
  period: { from: Date, to: Date },
  lines: [lineSchema],
  currency: { type: String, default: "EUR" },
  subtotal: Number,
  taxRate: Number,
  tax: Number,
  total: Number,
  amountPaid: { type: Number, default: 0 },
  credited: { type: Number, default: 0 },
  status: { type: String, enum: ["issued", "partially_paid", "paid", "void"], default: "issued" },
  issuedAt: { type: Date, default: Date.now },
  dueAt: Date,
  paidAt: Date,
  lastPaymentFailedAt: Date,
  reminderCount: { type: Number, default: 0 },
}, { timestamps: true });
invoiceSchema.plugin(tenantPlugin);
invoiceSchema.index({ companyId: 1, number: 1 }, { unique: true });
invoiceSchema.index({ companyId: 1, customerId: 1, issuedAt: -1 });
invoiceSchema.index({ companyId: 1, status: 1, dueAt: 1 });
/** One per-shipment invoice per shipment, even if delivery events are processed twice. */
invoiceSchema.index({ companyId: 1, "lines.shipmentId": 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: "invoice", "lines.shipmentId": { $exists: true } } });
export const Invoice = mongoose.model("Invoice", invoiceSchema, "invoices");

const paymentSchema = new Schema({
  companyId: tenantKey,
  invoiceId: { type: Schema.Types.ObjectId, ref: "Invoice", required: true },
  customerId: { type: Schema.Types.ObjectId, ref: "Customer", required: true },
  amount: { type: Number, required: true },
  method: { type: String, enum: ["card", "bank_transfer", "cash", "credit"], required: true },
  /** Card payments are charged by a background job through the gateway. */
  status: { type: String, enum: ["pending", "processing", "succeeded", "failed", "refunded"], default: "pending" },
  cardToken: String,
  gatewayRef: String,
  failureCode: String,
  failureMessage: String,
  attempts: { type: Number, default: 0 },
  idempotencyKey: { type: String, required: true },
  reference: String,
  recordedBy: { userId: String, name: String },
  processedAt: Date,
}, { timestamps: true });
paymentSchema.plugin(tenantPlugin);
paymentSchema.index({ companyId: 1, idempotencyKey: 1 }, { unique: true });
paymentSchema.index({ companyId: 1, invoiceId: 1 });
paymentSchema.index({ companyId: 1, customerId: 1, createdAt: -1 });
paymentSchema.index({ companyId: 1, status: 1, updatedAt: 1 });
export const Payment = mongoose.model("Payment", paymentSchema, "payments");

const expenseSchema = new Schema({
  companyId: tenantKey,
  driverId: { type: Schema.Types.ObjectId, ref: "Driver" },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle" },
  shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment" },
  category: { type: String, enum: ["fuel", "toll", "parking", "meals", "lodging", "repairs", "other"], required: true },
  amount: { type: Number, required: true, min: 0.01 },
  currency: { type: String, default: "EUR" },
  description: String,
  incurredAt: { type: Date, default: Date.now },
  receiptKey: String,
  status: { type: String, enum: ["submitted", "approved", "rejected", "reimbursed"], default: "submitted" },
  submittedBy: { userId: String, name: String },
  decidedBy: { userId: String, name: String },
  decidedAt: Date,
  decisionNote: String,
}, { timestamps: true });
expenseSchema.plugin(tenantPlugin);
expenseSchema.index({ companyId: 1, status: 1, incurredAt: -1 });
expenseSchema.index({ companyId: 1, driverId: 1, incurredAt: -1 });
export const Expense = mongoose.model("Expense", expenseSchema, "expenses");

/** Gapless per-company counters for invoice and credit note numbers. */
const counterSchema = new Schema({
  companyId: tenantKey, name: { type: String, required: true }, seq: { type: Number, default: 0 } });
counterSchema.plugin(tenantPlugin);
counterSchema.index({ companyId: 1, name: 1 }, { unique: true });
export const Counter = mongoose.model("Counter", counterSchema, "counters");
