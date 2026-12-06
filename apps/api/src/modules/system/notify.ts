import { CompanyMember } from "../identity/models";
import { emit } from "../../infra/socket";
import { Notification } from "./models";

export interface Note { type: string; title: string; body?: string; link?: string; severity?: "info" | "success" | "warning" | "critical" }

export async function notifyUsers(companyId: string, userIds: (string | { toString(): string })[], n: Note) {
  const ids = [...new Set(userIds.map(String))];
  if (!ids.length) return;
  const docs = await Notification.insertMany(ids.map((userId) => ({ companyId, userId, ...n })));
  for (const d of docs) emit(`user:${d.userId}`, "notification", d.toJSON());
}

export async function notifyRoles(companyId: string, roles: string[], n: Note, except?: string) {
  const members = await CompanyMember.find({ companyId, roleKey: { $in: roles }, status: "active" }, { userId: 1 });
  await notifyUsers(companyId, members.map((m) => m.userId).filter((u) => String(u) !== except), n);
}

export async function notifyCustomer(companyId: string, customerId: unknown, n: Note) {
  if (!customerId) return;
  const members = await CompanyMember.find({ companyId, customerId, status: "active" }, { userId: 1 });
  await notifyUsers(companyId, members.map((m) => m.userId), n);
}

export async function notifyDriver(companyId: string, driverId: unknown, n: Note) {
  if (!driverId) return;
  const members = await CompanyMember.find({ companyId, driverId, status: "active" }, { userId: 1 });
  await notifyUsers(companyId, members.map((m) => m.userId), n);
}
