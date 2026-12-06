import { Router } from "express";
import { z } from "zod";
import { audit } from "../../core/audit";
import { actor, cid, requirePerm } from "../../core/auth";
import { conflict, notFound } from "../../core/errors";
import { body, idParam, zAddress } from "../../core/http";
import { oid, tx } from "../../infra/db";
import { Invoice } from "../billing/models";
import { Shipment } from "../shipments/models";
import { addr } from "../shipments/service";
import { Customer } from "./models";

export const customerRoutes = Router();

customerRoutes.get("/", requirePerm("customers.read"), async (req, res) => {
  const companyId = cid(req);
  const customers = await Customer.find({ companyId }).sort({ name: 1 });
  const [ships, open] = await Promise.all([
    Shipment.aggregate([{ $match: { companyId: oid(companyId) } }, { $group: { _id: "$customerId", n: { $sum: 1 }, last: { $max: "$createdAt" } } }]),
    Invoice.aggregate([{ $match: { companyId: oid(companyId), kind: "invoice", status: { $in: ["issued", "partially_paid"] } } }, { $group: { _id: "$customerId", open: { $sum: { $subtract: [{ $subtract: ["$total", "$amountPaid"] }, "$credited"] } }, overdue: { $sum: { $cond: [{ $lt: ["$dueAt", new Date()] }, { $subtract: [{ $subtract: ["$total", "$amountPaid"] }, "$credited"] }, 0] } } } }]),
  ]);
  const f = (rows: any[], id: unknown) => rows.find((r) => String(r._id) === String(id));
  res.json({ customers: customers.map((c) => ({ ...c.toJSON(), shipments: f(ships, c._id)?.n ?? 0, lastShipmentAt: f(ships, c._id)?.last ?? null, openBalance: Math.round((f(open, c._id)?.open ?? 0) * 100) / 100, overdue: Math.round((f(open, c._id)?.overdue ?? 0) * 100) / 100 })) });
});

const zCustomer = z.object({
  name: z.string().min(2).max(120), code: z.string().min(2).max(20).regex(/^[A-Z0-9-]+$/i), email: z.string().email().optional(), phone: z.string().max(40).optional(), vatId: z.string().max(30).optional(),
  billingAddress: zAddress.optional(), defaultPickup: zAddress.optional(), billingMode: z.enum(["per_shipment", "monthly"]).default("per_shipment"),
  paymentTermsDays: z.number().int().min(0).max(120).default(14), creditLimit: z.number().min(0).default(5000), discountPct: z.number().min(0).max(50).default(0),
  status: z.enum(["active", "inactive"]).optional(),
});
customerRoutes.post("/", requirePerm("customers.manage"), async (req, res) => {
  const b = body(req, zCustomer);
  if (await Customer.exists({ companyId: cid(req), code: b.code.toUpperCase() })) throw conflict("Customer code already used");
  const c = await tx(async () => {
    const [c] = await Customer.create([{ companyId: cid(req), ...b, code: b.code.toUpperCase(), billingAddress: b.billingAddress && addr(b.billingAddress), defaultPickup: b.defaultPickup && addr(b.defaultPickup) }]);
    await audit(cid(req), actor(req.ctx), "customer.created", { type: "customer", id: c._id }, { name: b.name });
    return c;
  });
  res.status(201).json(c);
});
customerRoutes.patch("/:id", requirePerm("customers.manage"), async (req, res) => {
  const b = body(req, zCustomer.partial().extend({ creditHold: z.boolean().optional() }));
  const c = await tx(async () => {
    const c = await Customer.findOne({ companyId: cid(req), _id: idParam(req) });
    if (!c) throw notFound("Customer");
    const { billingAddress, defaultPickup, ...rest } = b;
    Object.assign(c, rest);
    if (billingAddress) c.billingAddress = addr(billingAddress) as any;
    if (defaultPickup) c.defaultPickup = addr(defaultPickup) as any;
    if (b.creditHold === false) { c.creditHoldReason = undefined; c.failedPayments = 0; }
    await c.save();
    await audit(cid(req), actor(req.ctx), b.creditHold === false ? "customer.credit_hold_cleared" : "customer.updated", { type: "customer", id: c._id }, b);
    return c;
  });
  res.json(c);
});
customerRoutes.get("/:id", requirePerm("customers.read"), async (req, res) => {
  const c = await Customer.findOne({ companyId: cid(req), _id: idParam(req) });
  if (!c) throw notFound("Customer");
  res.json(c);
});

/** The signed-in customer's own account. */
export const accountRoutes = Router();
accountRoutes.get("/", async (req, res) => {
  if (!req.ctx.customerId) throw notFound("Customer account");
  res.json(await Customer.findOne({ companyId: cid(req), _id: req.ctx.customerId }));
});
