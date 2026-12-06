import { Router } from "express";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, can, cid, requirePerm } from "../../core/auth";
import { badRequest, forbidden, notFound, unprocessable } from "../../core/errors";
import { body, idParam, query, zId } from "../../core/http";
import { idempotent } from "../../core/idempotency";
import { tx } from "../../infra/db";
import { Customer } from "../customers/models";
import { Driver } from "../drivers/models";
import { Vehicle } from "../fleet/models";
import { Shipment } from "../shipments/models";
import { Expense, Invoice, Payment } from "./models";
import { balanceOf, creditNote, invoiceShipment, pay, runMonthlyBilling, statement, zPay } from "./service";

export const billingRoutes = Router();
const own = (req: Parameters<typeof cid>[0]) => (req.ctx.customerId ? { customerId: req.ctx.customerId } : {});

billingRoutes.get("/invoices", requirePerm("billing.read"), async (req, res) => {
  const q = query(req, z.object({ status: z.string().optional(), customerId: zId.optional(), overdue: z.enum(["true"]).optional(), kind: z.enum(["invoice", "credit_note"]).optional() }));
  const f: Record<string, unknown> = { companyId: cid(req), ...own(req) };
  if (q.customerId && !req.ctx.customerId) f.customerId = q.customerId;
  if (q.status) f.status = { $in: q.status.split(",") };
  if (q.kind) f.kind = q.kind;
  if (q.overdue) { f.status = { $in: ["issued", "partially_paid"] }; f.dueAt = { $lt: new Date() }; }
  const rows = await Invoice.find(f).sort({ issuedAt: -1 }).limit(300);
  const customers = await Customer.find({ companyId: cid(req), _id: { $in: rows.map((r) => r.customerId) } }, { name: 1, code: 1 });
  res.json({ invoices: rows.map((i) => ({ ...i.toJSON(), balance: i.kind === "invoice" ? balanceOf(i) : 0, overdue: i.kind === "invoice" && ["issued", "partially_paid"].includes(i.status) && i.dueAt! < new Date(), customer: customers.find((c) => String(c._id) === String(i.customerId)) })) });
});

billingRoutes.get("/invoices/:id", requirePerm("billing.read"), async (req, res) => {
  const inv = await Invoice.findOne({ companyId: cid(req), _id: idParam(req), ...own(req) });
  if (!inv) throw notFound("Invoice");
  const [payments, credits, customer] = await Promise.all([
    Payment.find({ companyId: cid(req), invoiceId: inv._id }).sort({ createdAt: -1 }),
    Invoice.find({ companyId: cid(req), creditFor: inv._id }),
    Customer.findOne({ companyId: cid(req), _id: inv.customerId }, { name: 1, code: 1, billingAddress: 1, vatId: 1 }),
  ]);
  res.json({ invoice: { ...inv.toJSON(), balance: balanceOf(inv) }, payments: payments.map((p) => ({ ...p.toJSON(), cardToken: undefined })), credits, customer });
});

/** Pay (customers by card) or record a payment (staff). Idempotency-Key required. */
billingRoutes.post("/invoices/:id/payments", idempotent({ required: true }), async (req, res) => {
  if (!can(req.ctx, "billing.pay") && !can(req.ctx, "billing.manage")) throw forbidden();
  const r = await pay(req.ctx, idParam(req), body(req, zPay), req.header("Idempotency-Key")!);
  res.status(r.replayed ? 200 : 201).json({ ...r.payment.toJSON(), cardToken: undefined });
});

billingRoutes.post("/invoices/:id/credit", requirePerm("billing.manage"), async (req, res) => {
  const b = body(req, z.object({ amount: z.number().positive().optional(), reason: z.string().min(3).max(300) }));
  res.status(201).json(await creditNote(cid(req), idParam(req), b.amount ?? null, b.reason, actor(req.ctx)));
});

billingRoutes.post("/invoices/:id/void", requirePerm("billing.manage"), async (req, res) => {
  const b = body(req, z.object({ reason: z.string().min(3).max(300) }));
  const inv = await tx(async () => {
    const inv = await Invoice.findOne({ companyId: cid(req), _id: idParam(req) });
    if (!inv) throw notFound("Invoice");
    if (inv.amountPaid) throw unprocessable("Invoices with payments can't be voided; issue a credit note instead", "has_payments");
    inv.status = "void";
    await inv.save();
    await Shipment.updateMany({ companyId: cid(req), invoiceId: inv._id }, { invoiced: false, invoiceId: null });
    await audit(cid(req), actor(req.ctx), "invoice.voided", { type: "invoice", id: inv._id }, { reason: b.reason });
    return inv;
  });
  res.json(inv);
});

billingRoutes.post("/run-monthly", requirePerm("billing.manage"), async (req, res) => {
  const b = body(req, z.object({ before: z.coerce.date().optional() }));
  const issued = await runMonthlyBilling(cid(req), b.before ?? new Date());
  res.json({ issued: issued.length, invoices: issued.map((i) => i.number) });
});

billingRoutes.post("/shipments/:id/invoice", requirePerm("billing.manage"), async (req, res) => {
  const inv = await invoiceShipment(cid(req), idParam(req));
  if (!inv) throw unprocessable("Nothing to invoice (already invoiced, not delivered, or the customer is billed monthly)", "nothing_to_invoice");
  res.status(201).json(inv);
});

/** Shipping cost calculator with the company tariff (no booking). */
billingRoutes.get("/payments", requirePerm("billing.read"), async (req, res) => {
  const rows = await Payment.find({ companyId: cid(req), ...own(req) }).sort({ createdAt: -1 }).limit(300);
  const [invoices, customers] = await Promise.all([
    Invoice.find({ companyId: cid(req), _id: { $in: rows.map((r) => r.invoiceId) } }, { number: 1 }),
    Customer.find({ companyId: cid(req), _id: { $in: rows.map((r) => r.customerId) } }, { name: 1 }),
  ]);
  res.json({ payments: rows.map((p) => ({ ...p.toJSON(), cardToken: undefined, invoiceNumber: invoices.find((i) => String(i._id) === String(p.invoiceId))?.number, customer: customers.find((c) => String(c._id) === String(p.customerId))?.name })) });
});

billingRoutes.get("/statement", requirePerm("billing.read"), async (req, res) => {
  const q = query(req, z.object({ customerId: zId.optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }));
  const customerId = req.ctx.customerId ?? q.customerId;
  if (!customerId) throw badRequest("customerId is required");
  const to = q.to ?? new Date(), from = q.from ?? new Date(to.getTime() - 90 * 864e5);
  res.json(await statement(cid(req), customerId, from, to));
});

// Expenses
billingRoutes.get("/expenses", async (req, res) => {
  if (!can(req.ctx, "expenses.approve") && !can(req.ctx, "billing.manage") && !can(req.ctx, "expenses.submit")) throw forbidden();
  const f: Record<string, unknown> = { companyId: cid(req) };
  if (!can(req.ctx, "expenses.approve") && !can(req.ctx, "billing.manage")) f.driverId = req.ctx.driverId;
  if (req.query.status) f.status = String(req.query.status);
  const rows = await Expense.find(f).sort({ incurredAt: -1 }).limit(300);
  const [drivers, vehicles] = await Promise.all([Driver.find({ companyId: cid(req) }, { name: 1 }), Vehicle.find({ companyId: cid(req) }, { plate: 1 })]);
  res.json({ expenses: rows.map((e) => ({ ...e.toJSON(), driver: drivers.find((d) => String(d._id) === String(e.driverId))?.name, plate: vehicles.find((v) => String(v._id) === String(e.vehicleId))?.plate })) });
});
billingRoutes.post("/expenses", requirePerm("expenses.submit"), async (req, res) => {
  const b = body(req, z.object({ category: z.enum(["fuel", "toll", "parking", "meals", "lodging", "repairs", "other"]), amount: z.number().positive().max(10_000), description: z.string().max(300).optional(), vehicleId: zId.optional(), shipmentId: zId.optional(), incurredAt: z.coerce.date().optional(), driverId: zId.optional() }));
  const driverId = req.ctx.driverId ?? b.driverId;
  if (!driverId) throw badRequest("driverId is required");
  const [e] = await Expense.create([{ companyId: cid(req), ...b, driverId, submittedBy: { userId: req.ctx.userId, name: req.ctx.name } }]);
  res.status(201).json(e);
});
billingRoutes.post("/expenses/:id/:decision", async (req, res) => {
  const decision = req.params.decision;
  if (!["approve", "reject", "reimburse"].includes(decision)) throw notFound("Action");
  if (decision === "reimburse" ? !can(req.ctx, "billing.manage") : !can(req.ctx, "expenses.approve")) throw forbidden();
  const b = body(req, z.object({ note: z.string().max(300).optional() }));
  const from = decision === "reimburse" ? "approved" : "submitted";
  const to = { approve: "approved", reject: "rejected", reimburse: "reimbursed" }[decision];
  const e = await tx(async () => {
    const e = await Expense.findOne({ companyId: cid(req), _id: idParam(req) });
    if (!e) throw notFound("Expense");
    if (e.status !== from) throw unprocessable(`Expense is ${e.status}`, "invalid_state");
    if (e.submittedBy?.userId === req.ctx.userId) throw forbidden("You can't decide your own expense");
    if (decision === "reject" && !b.note) throw unprocessable("Give a reason for rejecting", "reason_required");
    e.status = to as any; e.decidedBy = { userId: req.ctx.userId, name: req.ctx.name } as any; e.decidedAt = new Date(); e.decisionNote = b.note;
    await e.save();
    await audit(cid(req), actor(req.ctx), `expense.${to}`, { type: "expense", id: e._id }, { amount: e.amount, note: b.note });
    return e;
  });
  res.json(e);
});
