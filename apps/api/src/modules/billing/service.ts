import { z } from "zod";
import { SYSTEM_ACTOR, can, type Ctx } from "../../core/auth";
import { audit } from "../../core/audit";
import { forbidden, notFound, unprocessable } from "../../core/errors";
import { money } from "../../core/http";
import { oid, tx } from "../../infra/db";
import { PermanentJobError, enqueue, every, registerJob } from "../../infra/queue";
import { Customer } from "../customers/models";
import { Company } from "../identity/models";
import { recordEvent } from "../shipments/events";
import { Shipment } from "../shipments/models";
import { notifyCustomer, notifyRoles } from "../system/notify";
import { publishWebhook } from "../system/webhooks";
import { GatewayUnavailable, charge } from "./gateway";
import { Counter, Invoice, Payment } from "./models";

async function nextNumber(companyId: string, kind: "INV" | "CN") {
  const year = new Date().getFullYear();
  const c = await Counter.findOneAndUpdate({ companyId, name: `${kind}-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `${kind}-${year}-${String(c.seq).padStart(6, "0")}`;
}

const balanceOf = (i: { total?: number | null; amountPaid?: number | null; credited?: number | null }) => money((i.total ?? 0) - (i.amountPaid ?? 0) - (i.credited ?? 0));
function settle(i: InstanceType<typeof Invoice>) {
  const bal = balanceOf(i);
  if (i.status === "void") return;
  if (bal <= 0) { i.status = i.amountPaid ? "paid" : "void"; i.paidAt ??= new Date(); }
  else i.status = i.amountPaid ? "partially_paid" : "issued";
}

async function issue(companyId: string, customerId: unknown, lines: { shipmentId?: unknown; description: string; quantity?: number; unitPrice: number }[], opts: { period?: { from: Date; to: Date } } = {}) {
  const [company, customer] = await Promise.all([Company.findById(companyId), Customer.findOne({ companyId, _id: customerId })]);
  if (!customer) throw notFound("Customer");
  const taxRate = company?.tariff?.taxRate ?? 0.19;
  const ls = lines.map((l) => ({ ...l, quantity: l.quantity ?? 1, amount: money((l.quantity ?? 1) * l.unitPrice) }));
  const subtotal = money(ls.reduce((s, l) => s + l.amount, 0)), tax = money(subtotal * taxRate);
  const [inv] = await Invoice.create([{
    companyId, number: await nextNumber(companyId, "INV"), customerId, lines: ls, currency: company?.tariff?.currency ?? "EUR", subtotal, taxRate, tax, total: money(subtotal + tax),
    dueAt: new Date(Date.now() + (customer.paymentTermsDays ?? 14) * 864e5), period: opts.period,
  }]);
  await Shipment.updateMany({ companyId, _id: { $in: ls.filter((l) => l.shipmentId).map((l) => l.shipmentId) } }, { invoiced: true, invoiceId: inv._id });
  return inv;
}

const shipmentLine = (s: InstanceType<typeof Shipment>) => ({
  shipmentId: s._id,
  description: `${s.trackingCode} · ${s.serviceLevel.replace("_", " ")} · ${s.pickup?.city} → ${s.dropoff?.city} · ${s.distanceKm} km, ${s.price?.chargeableKg} kg${s.status === "returned" ? " (returned to sender)" : ""}${s.reference ? ` · ref ${s.reference}` : ""}`,
  unitPrice: s.price?.net ?? 0,
});

/** Step 10: per-shipment customers are invoiced as soon as the shipment is delivered (or returned). */
export async function invoiceShipment(companyId: string, shipmentId: string) {
  try {
    const inv = await tx(async () => {
      const s = await Shipment.findOne({ companyId, _id: shipmentId });
      if (!s || s.invoiced || !["delivered", "returned"].includes(s.status)) return null;
      const customer = await Customer.findOne({ companyId, _id: s.customerId });
      if (customer?.billingMode !== "per_shipment") return null;
      const inv = await issue(companyId, s.customerId, [shipmentLine(s)]);
      await recordEvent(companyId, s._id, SYSTEM_ACTOR, { type: "payment", reason: `Invoice ${inv.number} issued`, data: { action: "invoiced", invoiceId: String(inv._id), total: inv.total } });
      return inv;
    });
    if (inv) await announce(companyId, inv);
    return inv;
  } catch (e: any) {
    if (e?.code === 11000) return null; // already invoiced by a concurrent run
    throw e;
  }
}

async function announce(companyId: string, inv: InstanceType<typeof Invoice>) {
  await notifyCustomer(companyId, inv.customerId, { type: "invoice.issued", title: `Invoice ${inv.number}`, body: `${inv.total} ${inv.currency}, due ${inv.dueAt?.toISOString().slice(0, 10)}`, link: `/portal/billing` });
  await publishWebhook(companyId, "invoice.issued", { invoiceId: String(inv._id), number: inv.number, total: inv.total, currency: inv.currency, dueAt: inv.dueAt }, inv.customerId);
}

/** Monthly customers: one invoice for everything delivered before `before` and not yet billed. */
export async function runMonthlyBilling(companyId: string, before = startOfMonth(new Date())) {
  const customers = await Customer.find({ companyId, billingMode: "monthly", status: "active" });
  const issued = [];
  for (const c of customers) {
    const shipments = await Shipment.find({ companyId, customerId: c._id, invoiced: false, status: { $in: ["delivered", "returned"] }, deliveredAt: { $lt: before } }).sort({ deliveredAt: 1 });
    if (!shipments.length) continue;
    try {
      const inv = await tx(() => issue(companyId, c._id, shipments.map(shipmentLine), { period: { from: shipments[0].deliveredAt!, to: before } }));
      issued.push(inv);
      await announce(companyId, inv);
    } catch (e: any) { if (e?.code !== 11000) throw e; }
  }
  return issued;
}
const startOfMonth = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

export async function creditNote(companyId: string, invoiceId: string, amount: number | null, reason: string, actor = SYSTEM_ACTOR) {
  return tx(async () => {
    const inv = await Invoice.findOne({ companyId, _id: invoiceId, kind: "invoice" });
    if (!inv) throw notFound("Invoice");
    const max = money((inv.total ?? 0) - (inv.credited ?? 0));
    const gross = money(Math.min(amount ?? max, max));
    if (gross <= 0) throw unprocessable("Nothing left to credit on this invoice", "nothing_to_credit");
    const net = money(gross / (1 + (inv.taxRate ?? 0)));
    const [cn] = await Invoice.create([{ companyId, number: await nextNumber(companyId, "CN"), kind: "credit_note", creditFor: inv._id, customerId: inv.customerId, lines: [{ description: `Credit for ${inv.number}: ${reason}`, quantity: 1, unitPrice: net, amount: net }], currency: inv.currency, subtotal: net, taxRate: inv.taxRate, tax: money(gross - net), total: gross, status: "paid", paidAt: new Date() }]);
    inv.credited = money((inv.credited ?? 0) + gross);
    settle(inv);
    await inv.save();
    await audit(companyId, actor, "invoice.credited", { type: "invoice", id: inv._id }, { creditNote: cn.number, amount: gross, reason });
    return cn;
  });
}

/** Lost or totally damaged after invoicing: credit the shipment's line in full. */
export async function creditShipment(companyId: string, shipmentId: string, reason: string) {
  const s = await Shipment.findOne({ companyId, _id: shipmentId });
  if (!s?.invoiceId) return null;
  const inv = await Invoice.findOne({ companyId, _id: s.invoiceId });
  const line = inv?.lines.find((l) => String(l.shipmentId) === shipmentId);
  if (!inv || !line) return null;
  return creditNote(companyId, String(inv._id), money((line.amount ?? 0) * (1 + (inv.taxRate ?? 0))), `${s.trackingCode} ${s.status}: ${reason}`);
}

export const zPay = z.object({
  method: z.enum(["card", "bank_transfer", "cash"]),
  amount: z.number().positive().optional(),
  cardToken: z.string().max(100).optional(),
  reference: z.string().max(100).optional(),
});

/**
 * Pay an invoice. Requires an Idempotency-Key: the same key always maps to the same payment
 * (enforced by a unique index too, not only the HTTP layer). Card payments are charged in the
 * background; bank transfers and cash are recorded by staff as received.
 */
export async function pay(ctx: Ctx, invoiceId: string, input: z.infer<typeof zPay>, idempotencyKey: string) {
  const companyId = ctx.companyId!;
  const existing = await Payment.findOne({ companyId, idempotencyKey });
  if (existing) return { payment: existing, replayed: true };
  if (input.method !== "card" && !can(ctx, "billing.manage")) throw forbidden("Only staff can record bank transfers and cash");
  if (input.method === "card" && !input.cardToken) throw unprocessable("cardToken is required for card payments", "card_required");
  const payment = await tx(async () => {
    const inv = await Invoice.findOne({ companyId, _id: invoiceId, kind: "invoice", ...(ctx.customerId ? { customerId: ctx.customerId } : {}) });
    if (!inv) throw notFound("Invoice");
    if (["paid", "void"].includes(inv.status)) throw unprocessable(`Invoice is already ${inv.status}`, "invoice_closed");
    const pending = await Payment.aggregate([{ $match: { companyId: oid(companyId), invoiceId: inv._id, status: { $in: ["pending", "processing"] } } }, { $group: { _id: null, sum: { $sum: "$amount" } } }]);
    const open = money(balanceOf(inv) - (pending[0]?.sum ?? 0));
    const amount = money(input.amount ?? open);
    if (open <= 0) throw unprocessable("A payment for this invoice is already being processed", "payment_in_progress");
    if (amount > open) throw unprocessable(`Amount exceeds the open balance of ${open}`, "overpayment");
    const card = input.method === "card";
    const [p] = await Payment.create([{ companyId, invoiceId: inv._id, customerId: inv.customerId, amount, method: input.method, cardToken: input.cardToken, reference: input.reference, idempotencyKey, status: card ? "pending" : "succeeded", processedAt: card ? undefined : new Date(), recordedBy: { userId: ctx.userId, name: ctx.name } }]);
    if (!card) await applyPayment(companyId, p);
    await audit(companyId, { userId: ctx.userId, name: ctx.name, role: ctx.role ?? "" }, "payment.created", { type: "payment", id: p._id }, { invoice: inv.number, amount, method: input.method });
    return p;
  });
  if (payment.method === "card") await enqueue("payment.process", { companyId, paymentId: String(payment._id) }, { jobId: `pay-${payment._id}`, attempts: 4, backoff: { type: "exponential", delay: 5000 } });
  else await paymentSucceeded(companyId, payment);
  return { payment, replayed: false };
}

async function applyPayment(companyId: string, p: InstanceType<typeof Payment>) {
  const inv = await Invoice.findOne({ companyId, _id: p.invoiceId });
  if (!inv) return;
  inv.amountPaid = money((inv.amountPaid ?? 0) + p.amount);
  settle(inv);
  await inv.save();
  await Customer.updateOne({ companyId, _id: p.customerId }, { failedPayments: 0 });
}

async function paymentSucceeded(companyId: string, p: InstanceType<typeof Payment>) {
  const inv = await Invoice.findOne({ companyId, _id: p.invoiceId });
  await notifyCustomer(companyId, p.customerId, { type: "payment.succeeded", title: `Payment received: ${p.amount} ${inv?.currency ?? ""}`, body: `Invoice ${inv?.number} is ${inv?.status.replace("_", " ")}`, link: "/portal/billing", severity: "success" });
  await publishWebhook(companyId, "payment.succeeded", { paymentId: String(p._id), invoiceId: String(p.invoiceId), invoiceNumber: inv?.number, amount: p.amount, invoiceStatus: inv?.status }, p.customerId);
}

/** Payment failure: the invoice stays open, the customer is told, and repeated failures put the account on credit hold. */
async function paymentFailed(companyId: string, paymentId: string, code: string, message: string) {
  const company = await Company.findById(companyId);
  const result = await tx(async () => {
    const p = await Payment.findOneAndUpdate({ companyId, _id: paymentId, status: { $in: ["pending", "processing"] } }, { status: "failed", failureCode: code, failureMessage: message, processedAt: new Date() }, { new: true });
    if (!p) return null;
    const inv = await Invoice.findOneAndUpdate({ companyId, _id: p.invoiceId }, { lastPaymentFailedAt: new Date() }, { new: true });
    const c = await Customer.findOneAndUpdate({ companyId, _id: p.customerId }, { $inc: { failedPayments: 1 } }, { new: true });
    let hold = false;
    if (c && !c.creditHold && c.failedPayments >= (company?.settings?.maxFailedPayments ?? 3)) {
      c.creditHold = true; c.creditHoldReason = `${c.failedPayments} failed payments in a row`;
      await c.save();
      hold = true;
      await audit(companyId, SYSTEM_ACTOR, "customer.credit_hold", { type: "customer", id: c._id }, { reason: c.creditHoldReason });
    }
    return { p, inv, hold, customer: c };
  });
  if (!result) return;
  const { p, inv, hold, customer } = result;
  await notifyCustomer(companyId, p.customerId, { type: "payment.failed", title: `Payment failed for ${inv?.number}`, body: `${message}. Please try another card.${hold ? " New bookings are paused until the balance is paid." : ""}`, link: "/portal/billing", severity: "critical" });
  await notifyRoles(companyId, ["ops_manager", "company_admin"], { type: "payment.failed", title: `Payment failed: ${customer?.name}`, body: `${inv?.number} · ${p.amount} · ${code}${hold ? " · account put on credit hold" : ""}`, link: "/billing", severity: "warning" });
  await publishWebhook(companyId, "payment.failed", { paymentId: String(p._id), invoiceId: String(p.invoiceId), invoiceNumber: inv?.number, amount: p.amount, failureCode: code }, p.customerId);
}

registerJob("payment.process", async ({ companyId, paymentId }, { attempt }) => {
  // Claim it, so two workers never charge the same payment concurrently.
  const p = await Payment.findOneAndUpdate({ companyId, _id: paymentId, status: "pending" }, { status: "processing", $inc: { attempts: 1 } }, { new: true });
  if (!p) return { skipped: true };
  const inv = await Invoice.findOne({ companyId, _id: p.invoiceId });
  let r;
  try {
    r = await charge(p.cardToken ?? "", p.amount, inv?.currency ?? "EUR", p.idempotencyKey);
  } catch (e) {
    if (e instanceof GatewayUnavailable && attempt < 4) {
      await Payment.updateOne({ companyId, _id: p._id }, { status: "pending" });
      throw e; // retried with backoff
    }
    await paymentFailed(companyId, String(p._id), "gateway_unavailable", "The payment provider is unavailable");
    throw new PermanentJobError("gateway unavailable");
  }
  if (!r.ok) { await paymentFailed(companyId, String(p._id), r.code, r.message); return { failed: r.code }; }
  const done = await tx(async () => {
    const claimed = await Payment.findOneAndUpdate({ companyId, _id: p._id, status: "processing" }, { status: "succeeded", gatewayRef: r.ref, processedAt: new Date() }, { new: true });
    if (claimed) await applyPayment(companyId, claimed);
    return claimed;
  });
  if (done) await paymentSucceeded(companyId, done);
  return { ok: true };
});

/** Recovers payments stuck in "processing" (e.g. the worker died mid-charge). The gateway's idempotency key prevents double charges. */
registerJob("payments.recover", async () => {
  const stuck = await Payment.find({ status: "processing", updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } }).setOptions({ allTenants: true }).limit(200);
  for (const p of stuck) {
    await Payment.updateOne({ companyId: p.companyId, _id: p._id, status: "processing" }, { status: "pending" });
    await enqueue("payment.process", { companyId: String(p.companyId), paymentId: String(p._id) }, { jobId: `pay-${p._id}-r${p.attempts}` });
  }
  return { recovered: stuck.length };
});
every("payments.recover", 5 * 60_000);

registerJob("invoice.shipment", async ({ companyId, shipmentId }) => { await invoiceShipment(companyId, shipmentId); });
registerJob("invoice.credit_shipment", async ({ companyId, shipmentId, reason }) => { await creditShipment(companyId, shipmentId, reason ?? "shipment not delivered"); });
registerJob("billing.monthly", async () => {
  const now = new Date();
  if (now.getUTCDate() !== 1) return { skipped: "runs on the 1st" };
  const companies = await Company.find({ status: "active" });
  let n = 0;
  for (const c of companies) n += (await runMonthlyBilling(String(c._id))).length;
  return { invoices: n };
});
every("billing.monthly", 6 * 3600_000);

/** Overdue reminders, at most one a week per invoice. */
registerJob("invoices.overdue", async () => {
  const now = new Date(), weekAgo = new Date(Date.now() - 7 * 864e5);
  const overdue = await Invoice.find({ kind: "invoice", status: { $in: ["issued", "partially_paid"] }, dueAt: { $lt: now }, $or: [{ reminderCount: 0 }, { updatedAt: { $lt: weekAgo } }] }).setOptions({ allTenants: true }).limit(500);
  for (const i of overdue) {
    await Invoice.updateOne({ companyId: i.companyId, _id: i._id }, { $inc: { reminderCount: 1 } });
    await notifyCustomer(String(i.companyId), i.customerId, { type: "invoice.overdue", title: `Invoice ${i.number} is overdue`, body: `${balanceOf(i)} ${i.currency} was due on ${i.dueAt!.toISOString().slice(0, 10)}`, link: "/portal/billing", severity: "warning" });
  }
  return { reminded: overdue.length };
});
every("invoices.overdue", 24 * 3600_000);

/** Customer account statement: opening balance, every invoice, credit note and payment in the period with a running balance, then ageing of what's open. */
export async function statement(companyId: string, customerId: string, from: Date, to: Date) {
  const customer = await Customer.findOne({ companyId, _id: customerId });
  if (!customer) throw notFound("Customer");
  const [invoices, payments] = await Promise.all([
    Invoice.find({ companyId, customerId, issuedAt: { $lte: to } }).sort({ issuedAt: 1 }),
    Payment.find({ companyId, customerId, status: "succeeded", processedAt: { $lte: to } }).sort({ processedAt: 1 }),
  ]);
  type Row = { date: Date; type: string; reference: string; description: string; debit: number; credit: number };
  const rows: Row[] = [
    ...invoices.map((i) => ({ date: i.issuedAt!, type: i.kind, reference: i.number, description: i.kind === "invoice" ? `${i.lines.length} shipment line${i.lines.length === 1 ? "" : "s"}` : i.lines[0]?.description ?? "", debit: i.kind === "invoice" ? i.total ?? 0 : 0, credit: i.kind === "credit_note" ? i.total ?? 0 : 0 })),
    ...payments.map((p) => ({ date: p.processedAt!, type: "payment", reference: p.gatewayRef ?? p.reference ?? String(p._id).slice(-8), description: `${p.method.replace("_", " ")} payment`, debit: 0, credit: p.amount })),
  ].sort((a, b) => a.date.getTime() - b.date.getTime());
  let opening = 0;
  for (const r of rows) if (r.date < from) opening += r.debit - r.credit;
  let bal = opening;
  const lines = rows.filter((r) => r.date >= from).map((r) => ({ ...r, balance: money((bal += r.debit - r.credit)) }));
  const now = Date.now(), aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  for (const i of invoices.filter((i) => i.kind === "invoice" && ["issued", "partially_paid"].includes(i.status))) {
    const days = Math.floor((now - i.dueAt!.getTime()) / 864e5), b = balanceOf(i);
    if (days <= 0) aging.current += b; else if (days <= 30) aging.d1_30 += b; else if (days <= 60) aging.d31_60 += b; else if (days <= 90) aging.d61_90 += b; else aging.d90_plus += b;
  }
  for (const k of Object.keys(aging) as (keyof typeof aging)[]) aging[k] = money(aging[k]);
  return { customer: { id: customer._id, name: customer.name, code: customer.code, creditHold: customer.creditHold, creditHoldReason: customer.creditHoldReason }, from, to, openingBalance: money(opening), lines, closingBalance: money(bal), aging };
}

export { balanceOf };
