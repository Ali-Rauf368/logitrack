import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import net from "node:net";
import { env } from "../../config/env";
import { badRequest } from "../../core/errors";
import { enqueue, registerJob } from "../../infra/queue";
import { WebhookEndpoint, WebhookEvent } from "./models";

export const newSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

/** Signature header: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body"> (verify, and reject old timestamps, to stop replays). */
export function sign(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

const PRIVATE = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^0\./, /^::1$/, /^f[cd]/i, /^fe80/i];
const isPrivate = (ip: string) => PRIVATE.some((r) => r.test(ip));

/** Blocks webhooks into the platform's own network (SSRF). Local targets are allowed only outside production. */
export async function assertSafeUrl(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw badRequest("Invalid URL"); }
  if (!["https:", "http:"].includes(u.protocol)) throw badRequest("Webhook URLs must use http or https");
  if (process.env.NODE_ENV !== "production") return;
  if (u.protocol !== "https:") throw badRequest("Webhook URLs must use https");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const ips = net.isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!ips.length || ips.some(isPrivate)) throw badRequest("Webhook URL must resolve to a public address");
}

/** Fan out an event to every active endpoint subscribed to it (company-wide ones, plus the customer's own). */
export async function publishWebhook(companyId: string, event: string, data: Record<string, unknown>, customerId?: unknown) {
  const endpoints = await WebhookEndpoint.find({ companyId, active: true, events: event, $or: [{ customerId: null }, ...(customerId ? [{ customerId }] : [])] });
  for (const ep of endpoints) {
    const doc = await WebhookEvent.create({ companyId, endpointId: ep._id, customerId: ep.customerId, event, payload: { event, createdAt: new Date().toISOString(), data } });
    (doc.payload as any).id = String(doc._id);
    await WebhookEvent.updateOne({ companyId, _id: doc._id }, { payload: doc.payload });
    await enqueue("webhook.deliver", { companyId, id: String(doc._id) }, { jobId: `wh-${doc._id}`, attempts: 6, backoff: { type: "exponential", delay: 10_000 } });
  }
}

export async function deliver(companyId: string, id: string, final: boolean) {
  const ev = await WebhookEvent.findOne({ companyId, _id: id });
  if (!ev || ev.status === "delivered") return;
  const ep = await WebhookEndpoint.findOne({ companyId, _id: ev.endpointId });
  if (!ep || !ep.active) { ev.status = "failed"; await ev.save(); return; }
  const body = JSON.stringify(ev.payload);
  const started = Date.now();
  let statusCode: number | undefined, error: string | undefined;
  try {
    const res = await fetch(ep.url, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(env.isTest ? 2000 : 10_000),
      headers: { "content-type": "application/json", "user-agent": "LogiTrack-Webhooks/1.0", "x-logitrack-event": ev.event, "x-logitrack-event-id": String(ev._id), "x-logitrack-signature": sign(ep.secret, body) },
      body,
    });
    statusCode = res.status;
    if (!res.ok) error = `HTTP ${res.status}`;
  } catch (e) { error = (e as Error).message; }
  ev.attempts.push({ at: new Date(), statusCode, error, durationMs: Date.now() - started });
  if (!error) {
    ev.status = "delivered"; ev.deliveredAt = new Date();
    await ev.save();
    if (ep.consecutiveFailures) await WebhookEndpoint.updateOne({ companyId, _id: ep._id }, { consecutiveFailures: 0 });
    return;
  }
  if (final) {
    ev.status = "failed";
    const failures = ep.consecutiveFailures + 1;
    await WebhookEndpoint.updateOne({ companyId, _id: ep._id }, failures >= 20 ? { consecutiveFailures: failures, active: false, disabledReason: "Disabled after 20 consecutive failed deliveries" } : { consecutiveFailures: failures });
  }
  await ev.save();
  throw new Error(error); // let the queue retry with backoff
}

registerJob("webhook.deliver", async ({ companyId, id }, { attempt }) => deliver(companyId, id, attempt >= 6));
