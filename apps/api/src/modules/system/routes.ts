import { Router } from "express";
import { z } from "zod";
import { AuditLog, audit } from "../../core/audit";
import { actor, can, cid, requirePerm } from "../../core/auth";
import { forbidden, notFound } from "../../core/errors";
import { body, idParam, query, zId } from "../../core/http";
import { enqueue, jobNames, queueStats, recentJobs, retryJob, runJobNow, scheduled } from "../../infra/queue";
import { getFile } from "../../infra/storage";
import { Notification, WEBHOOK_EVENTS, WebhookEndpoint, WebhookEvent } from "./models";
import { assertSafeUrl, newSecret } from "./webhooks";
import { tx } from "../../infra/db";
import { Shipment } from "../shipments/models";

export const systemRoutes = Router();

systemRoutes.get("/notifications", async (req, res) => {
  const f = { companyId: cid(req), userId: req.ctx.userId };
  const [items, unread] = await Promise.all([Notification.find(f).sort({ createdAt: -1 }).limit(50), Notification.countDocuments({ ...f, readAt: null })]);
  res.json({ notifications: items, unread });
});
systemRoutes.post("/notifications/read", async (req, res) => {
  const b = body(req, z.object({ ids: z.array(zId).max(200).optional() }));
  await Notification.updateMany({ companyId: cid(req), userId: req.ctx.userId, readAt: null, ...(b.ids ? { _id: { $in: b.ids } } : {}) }, { readAt: new Date() });
  res.json({ ok: true });
});

// Webhooks: company-wide endpoints (webhooks.manage staff) or a customer's own.
const scope = (req: Parameters<typeof cid>[0]) => ({ companyId: cid(req), ...(req.ctx.customerId ? { customerId: req.ctx.customerId } : {}) });
systemRoutes.get("/webhooks", requirePerm("webhooks.manage"), async (req, res) => {
  const endpoints = await WebhookEndpoint.find(scope(req)).sort({ createdAt: 1 });
  res.json({ endpoints: endpoints.map((e) => ({ ...e.toJSON(), secret: `${e.secret.slice(0, 10)}…` })), events: WEBHOOK_EVENTS });
});
const zEndpoint = z.object({ url: z.string().url().max(500), description: z.string().max(200).optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1), active: z.boolean().default(true) });
systemRoutes.post("/webhooks", requirePerm("webhooks.manage"), async (req, res) => {
  const b = body(req, zEndpoint);
  await assertSafeUrl(b.url);
  const e = await tx(async () => {
    const [e] = await WebhookEndpoint.create([{ ...scope(req), customerId: req.ctx.customerId ?? null, ...b, secret: newSecret() }]);
    await audit(cid(req), actor(req.ctx), "webhook.created", { type: "webhook", id: e._id }, { url: b.url, events: b.events });
    return e;
  });
  res.status(201).json(e); // the full secret is shown once, on creation
});
systemRoutes.put("/webhooks/:id", requirePerm("webhooks.manage"), async (req, res) => {
  const b = body(req, zEndpoint);
  await assertSafeUrl(b.url);
  const e = await WebhookEndpoint.findOneAndUpdate({ ...scope(req), _id: idParam(req) }, { ...b, ...(b.active ? { consecutiveFailures: 0, disabledReason: null } : {}) }, { new: true });
  if (!e) throw notFound("Webhook");
  res.json({ ...e.toJSON(), secret: `${e.secret.slice(0, 10)}…` });
});
systemRoutes.delete("/webhooks/:id", requirePerm("webhooks.manage"), async (req, res) => {
  const r = await WebhookEndpoint.deleteOne({ ...scope(req), _id: idParam(req) });
  if (!r.deletedCount) throw notFound("Webhook");
  res.json({ ok: true });
});
systemRoutes.post("/webhooks/:id/test", requirePerm("webhooks.manage"), async (req, res) => {
  const e = await WebhookEndpoint.findOne({ ...scope(req), _id: idParam(req) });
  if (!e) throw notFound("Webhook");
  const [ev] = await WebhookEvent.create([{ companyId: cid(req), endpointId: e._id, customerId: e.customerId, event: "ping", payload: { event: "ping", createdAt: new Date().toISOString(), data: { message: "Test delivery from LogiTrack" } } }]);
  await enqueue("webhook.deliver", { companyId: cid(req), id: String(ev._id) }, { jobId: `wh-${ev._id}`, attempts: 1 });
  res.json({ queued: String(ev._id) });
});
systemRoutes.get("/webhooks/:id/events", requirePerm("webhooks.manage"), async (req, res) => {
  const e = await WebhookEndpoint.findOne({ ...scope(req), _id: idParam(req) });
  if (!e) throw notFound("Webhook");
  res.json({ events: await WebhookEvent.find({ companyId: cid(req), endpointId: e._id }).sort({ createdAt: -1 }).limit(100) });
});
systemRoutes.post("/webhook-events/:id/redeliver", requirePerm("webhooks.manage"), async (req, res) => {
  const ev = await WebhookEvent.findOne({ ...scope(req), _id: idParam(req) });
  if (!ev) throw notFound("Webhook event");
  ev.status = "pending";
  await ev.save();
  await enqueue("webhook.deliver", { companyId: cid(req), id: String(ev._id) }, { jobId: `wh-${ev._id}-${Date.now()}`, attempts: 1 });
  res.json({ ok: true });
});

systemRoutes.get("/audit", requirePerm("audit.read"), async (req, res) => {
  const q = query(req, z.object({ action: z.string().max(40).optional(), entityType: z.string().max(30).optional(), entityId: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }));
  const f: Record<string, unknown> = { companyId: cid(req) };
  if (q.action) f.action = new RegExp(`^${q.action.replace(/[^a-z_.]/g, "")}`);
  if (q.entityType) f["entity.type"] = q.entityType;
  if (q.entityId) f["entity.id"] = q.entityId;
  res.json({ events: await AuditLog.find(f).sort({ at: -1 }).limit(q.limit) });
});

systemRoutes.get("/jobs", requirePerm("company.settings"), async (_req, res) => {
  res.json({ stats: await queueStats(), handlers: jobNames(), scheduled: scheduled(), recent: await recentJobs() });
});
const TENANT_SAFE_JOBS = ["shipments.detect_delays", "outbox.sweep", "invoices.overdue", "payments.recover"];
systemRoutes.post("/jobs/run", requirePerm("company.settings"), async (req, res) => {
  const b = body(req, z.object({ name: z.string() }));
  if (!TENANT_SAFE_JOBS.includes(b.name)) throw forbidden("That job can't be run by hand");
  res.json({ result: await runJobNow(b.name) });
});
systemRoutes.post("/jobs/:id/retry", async (req, res) => {
  if (!req.ctx.isSuperAdmin) throw forbidden();
  await retryJob(req.params.id);
  res.json({ ok: true });
});

/** Files are keyed by company; POD photos are visible to the shipment's customer too. */
systemRoutes.get("/files/*key", async (req, res) => {
  const key = ([] as string[]).concat((req.params as any).key).join("/");
  if (!key.startsWith(`${cid(req)}/`)) throw notFound("File");
  if (req.ctx.customerId) {
    const mine = await Shipment.exists({ companyId: cid(req), customerId: req.ctx.customerId, $or: [{ "pod.signatureKey": key }, { "pod.photoKey": key }] });
    if (!mine) throw notFound("File");
  } else if (!can(req.ctx, "shipments.read") && !can(req.ctx, "fleet.read")) throw forbidden();
  const f = await getFile(key);
  if (!f) throw notFound("File");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.type(f.contentType).send(f.body);
});
