import mongoose, { Schema } from "mongoose";
import { tenantKey, tenantPlugin } from "../../infra/db";

const notificationSchema = new Schema({
  companyId: tenantKey,
  userId: { type: Schema.Types.ObjectId, required: true },
  type: { type: String, required: true },
  title: { type: String, required: true },
  body: String,
  link: String,
  severity: { type: String, enum: ["info", "success", "warning", "critical"], default: "info" },
  readAt: Date,
}, { timestamps: true });
notificationSchema.plugin(tenantPlugin);
notificationSchema.index({ companyId: 1, userId: 1, createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
export const Notification = mongoose.model("Notification", notificationSchema, "notifications");

export const WEBHOOK_EVENTS = ["shipment.created", "shipment.status_changed", "shipment.delayed", "shipment.exception", "shipment.address_changed", "shipment.delivered", "invoice.issued", "payment.succeeded", "payment.failed"] as const;

const endpointSchema = new Schema({
  companyId: tenantKey,
  /** null: all of the company's shipments. Set: only that customer's (customers manage their own). */
  customerId: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
  url: { type: String, required: true },
  description: String,
  secret: { type: String, required: true },
  events: [{ type: String, enum: WEBHOOK_EVENTS }],
  active: { type: Boolean, default: true },
  consecutiveFailures: { type: Number, default: 0 },
  disabledReason: String,
}, { timestamps: true });
endpointSchema.plugin(tenantPlugin);
export const WebhookEndpoint = mongoose.model("WebhookEndpoint", endpointSchema, "webhook_endpoints");

const attemptSchema = new Schema({ at: Date, statusCode: Number, error: String, durationMs: Number }, { _id: false });
const webhookEventSchema = new Schema({
  companyId: tenantKey,
  endpointId: { type: Schema.Types.ObjectId, required: true },
  customerId: { type: Schema.Types.ObjectId, default: null },
  event: { type: String, required: true },
  payload: Schema.Types.Mixed,
  status: { type: String, enum: ["pending", "delivered", "failed"], default: "pending" },
  attempts: [attemptSchema],
  deliveredAt: Date,
}, { timestamps: true });
webhookEventSchema.plugin(tenantPlugin);
webhookEventSchema.index({ companyId: 1, endpointId: 1, createdAt: -1 });
webhookEventSchema.index({ companyId: 1, status: 1 });
webhookEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 86400 });
export const WebhookEvent = mongoose.model("WebhookEvent", webhookEventSchema, "webhook_events");
