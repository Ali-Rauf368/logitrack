import mongoose, { Schema } from "mongoose";
import { tenantKey, tenantPlugin } from "../infra/db";
import type { Actor } from "./auth";

const auditSchema = new Schema({
  companyId: tenantKey,
  actor: { userId: String, name: String, role: String },
  action: { type: String, required: true },
  entity: { type: { type: String }, id: String },
  data: Schema.Types.Mixed,
  ip: String,
  at: { type: Date, default: Date.now },
});
auditSchema.plugin(tenantPlugin);
auditSchema.index({ companyId: 1, at: -1 });
auditSchema.index({ companyId: 1, "entity.type": 1, "entity.id": 1, at: -1 });
auditSchema.index({ at: 1 }, { expireAfterSeconds: 400 * 86400 });
export const AuditLog = mongoose.model("AuditLog", auditSchema, "audit_logs");

/** Written inside the caller's transaction, so the log entry commits or rolls back with the change. */
export async function audit(companyId: string, actor: Actor, action: string, entity: { type: string; id: unknown }, data: Record<string, unknown> = {}, ip?: string) {
  await AuditLog.create([{ companyId, actor, action, entity: { type: entity.type, id: String(entity.id) }, data, ip }]);
}
