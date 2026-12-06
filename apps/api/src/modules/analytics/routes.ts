import { Router } from "express";
import { z } from "zod";
import { cid, requirePerm } from "../../core/auth";
import { money, query } from "../../core/http";
import { oid } from "../../infra/db";
import { Expense, Invoice, Payment } from "../billing/models";
import { Customer } from "../customers/models";
import { Driver } from "../drivers/models";
import { FuelRecord, Vehicle } from "../fleet/models";
import { ACTIVE, Shipment } from "../shipments/models";

export const analyticsRoutes = Router();

/** Operations dashboard: delivery success, on-time rate, exceptions, revenue, fuel, utilisation. */
analyticsRoutes.get("/overview", requirePerm("analytics.read"), async (req, res) => {
  const { days } = query(req, z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }));
  const companyId = cid(req), c = oid(companyId);
  const since = new Date(Date.now() - days * 864e5);
  const [byStatus, finished, daily, exceptions, revenue, collected, open, fuel, expenses, vehicles, topCustomers, live] = await Promise.all([
    Shipment.aggregate([{ $match: { companyId: c, createdAt: { $gte: since } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Shipment.aggregate([{ $match: { companyId: c, status: { $in: ["delivered", "returned", "lost", "damaged"] }, updatedAt: { $gte: since } } }, {
      $group: {
        _id: null, total: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        onTime: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "delivered"] }, { $lte: ["$deliveredAt", "$promisedBy"] }] }, 1, 0] } },
        firstAttempt: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "delivered"] }, { $eq: ["$attempts", 0] }] }, 1, 0] } },
        hours: { $avg: { $cond: [{ $eq: ["$status", "delivered"] }, { $divide: [{ $subtract: ["$deliveredAt", "$createdAt"] }, 3600_000] }, null] } },
        km: { $sum: "$distanceKm" },
      },
    }]),
    Shipment.aggregate([{ $match: { companyId: c, createdAt: { $gte: since } } }, { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, booked: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } }, failed: { $sum: { $cond: [{ $in: ["$status", ["returned", "lost", "damaged"]] }, 1, 0] } }, revenue: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, "$price.net", 0] } } } }, { $sort: { _id: 1 } }]),
    Shipment.aggregate([{ $match: { companyId: c, "exception.at": { $gte: since } } }, { $group: { _id: "$exception.type", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Invoice.aggregate([{ $match: { companyId: c, kind: "invoice", status: { $ne: "void" }, issuedAt: { $gte: since } } }, { $group: { _id: null, net: { $sum: "$subtotal" }, gross: { $sum: "$total" } } }]),
    Payment.aggregate([{ $match: { companyId: c, status: "succeeded", processedAt: { $gte: since } } }, { $group: { _id: null, sum: { $sum: "$amount" }, n: { $sum: 1 } } }]),
    Invoice.aggregate([{ $match: { companyId: c, kind: "invoice", status: { $in: ["issued", "partially_paid"] } } }, { $group: { _id: null, open: { $sum: { $subtract: [{ $subtract: ["$total", "$amountPaid"] }, "$credited"] } }, overdue: { $sum: { $cond: [{ $lt: ["$dueAt", new Date()] }, { $subtract: [{ $subtract: ["$total", "$amountPaid"] }, "$credited"] }, 0] } } } }]),
    FuelRecord.aggregate([{ $match: { companyId: c, at: { $gte: since } } }, { $group: { _id: null, cost: { $sum: "$total" }, liters: { $sum: "$liters" } } }]),
    Expense.aggregate([{ $match: { companyId: c, incurredAt: { $gte: since }, status: { $in: ["approved", "reimbursed"] } } }, { $group: { _id: "$category", sum: { $sum: "$amount" } } }]),
    Vehicle.aggregate([{ $match: { companyId: c, status: { $ne: "retired" } } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Shipment.aggregate([{ $match: { companyId: c, status: "delivered", deliveredAt: { $gte: since } } }, { $group: { _id: "$customerId", revenue: { $sum: "$price.net" }, n: { $sum: 1 } } }, { $sort: { revenue: -1 } }, { $limit: 6 }]),
    Shipment.countDocuments({ companyId, status: { $in: ACTIVE } }),
  ]);
  const f = finished[0] ?? { total: 0, delivered: 0, onTime: 0, firstAttempt: 0, hours: null, km: 0 };
  const customers = await Customer.find({ companyId, _id: { $in: topCustomers.map((t) => t._id) } }, { name: 1 });
  const fleet = Object.fromEntries(vehicles.map((v) => [v._id, v.n])) as Record<string, number>;
  const totalVehicles = Object.values(fleet).reduce((a, b) => a + b, 0);
  const km = Math.max(f.km, 1);
  res.json({
    days,
    kpis: {
      booked: byStatus.reduce((s, x) => s + x.n, 0), active: live,
      successRate: f.total ? f.delivered / f.total : null, onTimeRate: f.delivered ? f.onTime / f.delivered : null, firstAttemptRate: f.delivered ? f.firstAttempt / f.delivered : null,
      avgDeliveryHours: f.hours ? Math.round(f.hours * 10) / 10 : null,
      revenue: money(revenue[0]?.net ?? 0), collected: money(collected[0]?.sum ?? 0), receivables: money(open[0]?.open ?? 0), overdue: money(open[0]?.overdue ?? 0),
      fuelCost: money(fuel[0]?.cost ?? 0), fuelLiters: money(fuel[0]?.liters ?? 0), fuelCostPerKm: money((fuel[0]?.cost ?? 0) / km),
      vehicleUtilisation: totalVehicles ? (fleet.in_use ?? 0) / totalVehicles : null, fleet,
      pendingApproval: byStatus.find((s) => s._id === "requested")?.n ?? 0,
      exceptionsOpen: await Shipment.countDocuments({ companyId, status: { $in: ["on_hold", "failed_attempt", "returning"] } }),
      delayedActive: await Shipment.countDocuments({ companyId, delayed: true, status: { $in: ACTIVE } }),
    },
    statuses: Object.fromEntries(byStatus.map((s) => [s._id, s.n])),
    daily: daily.map((d) => ({ date: d._id, booked: d.booked, delivered: d.delivered, failed: d.failed, revenue: money(d.revenue) })),
    exceptions: exceptions.map((e) => ({ type: e._id, count: e.n })),
    expenses: expenses.map((e) => ({ category: e._id, amount: money(e.sum) })),
    topCustomers: topCustomers.map((t) => ({ name: customers.find((c2) => String(c2._id) === String(t._id))?.name ?? "?", revenue: money(t.revenue), shipments: t.n })),
  });
});

/** Driver performance: deliveries, on-time, first-attempt success, failed attempts, POD quality, distance. */
analyticsRoutes.get("/drivers", requirePerm("analytics.read", "drivers.read"), async (req, res) => {
  const { days } = query(req, z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }));
  const companyId = cid(req), c = oid(companyId), since = new Date(Date.now() - days * 864e5);
  const [drivers, stats, declines, expenses] = await Promise.all([
    Driver.find({ companyId }),
    Shipment.aggregate([{ $match: { companyId: c, driverId: { $ne: null }, status: { $in: ["delivered", "returned", "lost", "damaged"] }, updatedAt: { $gte: since } } }, {
      $group: {
        _id: "$driverId", finished: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
        onTime: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "delivered"] }, { $lte: ["$deliveredAt", "$promisedBy"] }] }, 1, 0] } },
        firstAttempt: { $sum: { $cond: [{ $and: [{ $eq: ["$status", "delivered"] }, { $eq: ["$attempts", 0] }] }, 1, 0] } },
        failedAttempts: { $sum: "$attempts" }, km: { $sum: "$distanceKm" }, flaggedPod: { $sum: { $cond: ["$pod.flagged", 1, 0] } },
        damaged: { $sum: { $cond: [{ $eq: ["$status", "damaged"] }, 1, 0] } }, revenue: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, "$price.net", 0] } },
      },
    }]),
    (await import("../drivers/models")).DriverAssignment.aggregate([{ $match: { companyId: c, status: "declined", updatedAt: { $gte: since } } }, { $group: { _id: "$driverId", n: { $sum: 1 } } }]),
    Expense.aggregate([{ $match: { companyId: c, incurredAt: { $gte: since }, status: { $in: ["approved", "reimbursed"] } } }, { $group: { _id: "$driverId", sum: { $sum: "$amount" } } }]),
  ]);
  const g = (rows: any[], id: unknown) => rows.find((r) => String(r._id) === String(id));
  res.json({ days, drivers: drivers.map((d) => {
    const s = g(stats, d._id) ?? {};
    return {
      id: d._id, name: d.name, status: d.status, delivered: s.delivered ?? 0, finished: s.finished ?? 0,
      successRate: s.finished ? s.delivered / s.finished : null, onTimeRate: s.delivered ? s.onTime / s.delivered : null, firstAttemptRate: s.delivered ? s.firstAttempt / s.delivered : null,
      failedAttempts: s.failedAttempts ?? 0, declined: g(declines, d._id)?.n ?? 0, flaggedPod: s.flaggedPod ?? 0, damaged: s.damaged ?? 0,
      km: Math.round(s.km ?? 0), revenue: money(s.revenue ?? 0), expenses: money(g(expenses, d._id)?.sum ?? 0),
    };
  }).sort((a, b) => b.delivered - a.delivered) });
});
