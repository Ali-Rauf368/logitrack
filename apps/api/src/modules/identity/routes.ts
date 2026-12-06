import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { audit } from "../../core/audit";
import { REFRESH_COOKIE, actor, authenticate, buildCtx, cid, issueRefresh, requireCompany, requirePerm, revokeRefresh, rotateRefresh, signAccess } from "../../core/auth";
import { badRequest, conflict, forbidden, notFound, unauthorized, unprocessable } from "../../core/errors";
import { body, idParam, zId } from "../../core/http";
import { ALL_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES } from "../../core/permissions";
import { crossTenant, oid, tx } from "../../infra/db";
import { Driver } from "../drivers/models";
import { Customer } from "../customers/models";
import { Shipment } from "../shipments/models";
import { Company, CompanyMember, RefreshToken, Role, User } from "./models";
import { setupCompany } from "./setup";

const cookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/api/auth", maxAge: 30 * 864e5 };
const meta = (req: Request) => ({ ua: req.get("user-agent"), ip: req.ip });

async function sessionResponse(res: Response, userId: string, companyId: string | null, refresh: string) {
  res.cookie(REFRESH_COOKIE, refresh, cookieOpts);
  const ctx = await buildCtx(userId, companyId);
  const memberships = await CompanyMember.find({ userId, status: "active" }).setOptions({ allTenants: true });
  const companies = await Company.find({ _id: { $in: memberships.map((m) => m.companyId) } }, { name: 1, status: 1 });
  return {
    accessToken: await signAccess(userId, companyId),
    expiresIn: 15 * 60,
    user: { id: userId, name: ctx.name, email: ctx.email, isSuperAdmin: ctx.isSuperAdmin, companyId: ctx.companyId, companyName: ctx.companyName, role: ctx.role, roleName: ctx.role ? (await Role.findOne({ companyId: ctx.companyId, key: ctx.role }))?.name ?? ctx.role : ctx.isSuperAdmin ? "Super Admin" : null, permissions: [...ctx.permissions], driverId: ctx.driverId, customerId: ctx.customerId },
    companies: companies.map((c) => ({ id: c._id, name: c.name, role: memberships.find((m) => String(m.companyId) === String(c._id))?.roleKey, status: c.status })),
  };
}

export const authRoutes = Router();

authRoutes.post("/login", async (req, res) => {
  const b = body(req, z.object({ email: z.string().email(), password: z.string().min(1), companyId: zId.optional() }));
  const user = await User.findOne({ email: b.email.toLowerCase() });
  // Compare against a dummy hash when the user doesn't exist, so timing doesn't reveal which emails are registered.
  const ok = await bcrypt.compare(b.password, user?.passwordHash ?? "$2a$10$CwTycUXWue0Thq9StjUM0uJ8.Q5kz7d4G1lGx1J0y8XoP2s0x5Hxa");
  if (!user || !ok || user.disabled) throw unauthorized("Wrong email or password");
  const memberships = await CompanyMember.find({ userId: user._id, status: "active" }).setOptions({ allTenants: true }).sort({ lastSeenAt: -1 });
  let companyId = b.companyId ?? (memberships[0] ? String(memberships[0].companyId) : null);
  if (b.companyId && !memberships.some((m) => String(m.companyId) === b.companyId) && !user.isSuperAdmin) throw forbidden("You're not a member of that company");
  if (!companyId && !user.isSuperAdmin) throw forbidden("Your account isn't linked to a company yet");
  if (user.isSuperAdmin && !b.companyId && !memberships.length) companyId = null;
  user.lastLoginAt = new Date();
  await user.save();
  const refresh = await issueRefresh(user._id, companyId, meta(req));
  res.json(await sessionResponse(res, String(user._id), companyId, refresh));
});

authRoutes.post("/refresh", async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw unauthorized();
  const b = body(req, z.object({ companyId: zId.nullable().optional() }));
  if (b.companyId !== undefined) {
    // Switching company: verify membership first.
    const r = await RefreshToken.findOne({ tokenHash: require("node:crypto").createHash("sha256").update(token).digest("hex") });
    if (r && b.companyId) {
      const user = await User.findById(r.userId);
      const member = await CompanyMember.findOne({ companyId: b.companyId, userId: r.userId, status: "active" });
      if (!member && !user?.isSuperAdmin) throw forbidden("You're not a member of that company");
    }
  }
  const r = await rotateRefresh(token, meta(req), b.companyId);
  res.json(await sessionResponse(res, r.userId, r.companyId, r.refresh));
});

authRoutes.post("/logout", async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) await revokeRefresh(token);
  res.clearCookie(REFRESH_COOKIE, { path: "/api/auth" });
  res.json({ ok: true });
});

authRoutes.get("/me", authenticate, async (req, res) => {
  const c = req.ctx;
  res.json({ id: c.userId, name: c.name, email: c.email, isSuperAdmin: c.isSuperAdmin, companyId: c.companyId, companyName: c.companyName, role: c.role, permissions: [...c.permissions], driverId: c.driverId, customerId: c.customerId });
});

authRoutes.get("/sessions", authenticate, async (req, res) => {
  const rows = await RefreshToken.find({ userId: req.ctx.userId, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ updatedAt: -1 });
  res.json({ sessions: rows.map((r) => ({ id: r._id, userAgent: r.userAgent, ip: r.ip, createdAt: r.createdAt, family: r.family })) });
});

authRoutes.delete("/sessions/:id", authenticate, async (req, res) => {
  const r = await RefreshToken.findOne({ _id: idParam(req), userId: req.ctx.userId });
  if (!r) throw notFound("Session");
  await RefreshToken.updateMany({ family: r.family, revokedAt: null }, { revokedAt: new Date() });
  res.json({ ok: true });
});

authRoutes.post("/password", authenticate, async (req, res) => {
  const b = body(req, z.object({ current: z.string(), next: z.string().min(10).max(200) }));
  const user = await User.findById(req.ctx.userId);
  if (!user || !(await bcrypt.compare(b.current, user.passwordHash))) throw unauthorized("Current password is wrong");
  user.passwordHash = await bcrypt.hash(b.next, 10);
  await user.save();
  await RefreshToken.updateMany({ userId: user._id, revokedAt: null }, { revokedAt: new Date() });
  const refresh = await issueRefresh(user._id, req.ctx.companyId, meta(req));
  res.json(await sessionResponse(res, String(user._id), req.ctx.companyId, refresh));
});

// ---------- Company administration (tenant) ----------
export const adminRoutes = Router();
adminRoutes.use(requireCompany);

adminRoutes.get("/company", async (req, res) => res.json(await Company.findById(cid(req))));
adminRoutes.patch("/company", requirePerm("company.settings"), async (req, res) => {
  const b = body(req, z.object({
    name: z.string().min(2).max(100).optional(),
    tariff: z.object({ baseFee: z.number().min(0), perKm: z.number().min(0), perKg: z.number().min(0), fuelSurchargePct: z.number().min(0).max(1), taxRate: z.number().min(0).max(0.5), minimumCharge: z.number().min(0), volumetricDivisor: z.number().min(1000).max(10000), serviceMultipliers: z.object({ standard: z.number().positive(), express: z.number().positive(), same_day: z.number().positive() }), serviceHours: z.object({ standard: z.number().positive(), express: z.number().positive(), same_day: z.number().positive() }) }).partial().optional(),
    settings: z.object({ maxDeliveryAttempts: z.number().int().min(1).max(10), podMaxDistanceM: z.number().int().min(20).max(5000), arrivalAlertM: z.number().int().min(100).max(10000), fuelPricePerLiter: z.number().positive(), paymentTermsDays: z.number().int().min(0).max(120), maxFailedPayments: z.number().int().min(1).max(20) }).partial().optional(),
  }));
  const set: Record<string, unknown> = {};
  if (b.name) set.name = b.name;
  for (const [k, v] of Object.entries(b.tariff ?? {})) set[`tariff.${k}`] = v;
  for (const [k, v] of Object.entries(b.settings ?? {})) set[`settings.${k}`] = v;
  const c = await tx(async () => {
    const c = await Company.findByIdAndUpdate(cid(req), { $set: set }, { new: true });
    await audit(cid(req), actor(req.ctx), "company.updated", { type: "company", id: cid(req) }, b);
    return c;
  });
  res.json(c);
});

adminRoutes.get("/members", requirePerm("members.manage"), async (req, res) => {
  const members = await CompanyMember.find({ companyId: cid(req) }).sort({ createdAt: 1 });
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) } }, { name: 1, email: 1, lastLoginAt: 1 });
  res.json({ members: members.map((m) => ({ ...m.toJSON(), user: users.find((u) => String(u._id) === String(m.userId)) })) });
});

const zMember = z.object({ email: z.string().email(), name: z.string().min(2).max(100), roleKey: z.string(), driverId: zId.nullable().optional(), customerId: zId.nullable().optional() });
adminRoutes.post("/members", requirePerm("members.manage"), async (req, res) => {
  const b = body(req, zMember);
  const companyId = cid(req);
  if (!(await Role.exists({ companyId, key: b.roleKey }))) throw badRequest("Unknown role");
  if (b.roleKey === "driver" && !b.driverId) throw badRequest("Link driver accounts to a driver profile");
  if (b.roleKey === "customer" && !b.customerId) throw badRequest("Link customer accounts to a customer");
  if (b.driverId && !(await Driver.exists({ companyId, _id: b.driverId }))) throw notFound("Driver");
  if (b.customerId && !(await Customer.exists({ companyId, _id: b.customerId }))) throw notFound("Customer");
  const r = await tx(async () => {
    let user = await User.findOne({ email: b.email.toLowerCase() });
    let tempPassword: string | null = null;
    if (!user) {
      tempPassword = require("node:crypto").randomBytes(9).toString("base64url");
      [user] = await User.create([{ email: b.email, name: b.name, passwordHash: await bcrypt.hash(tempPassword!, 10) }]);
    }
    if (await CompanyMember.exists({ companyId, userId: user!._id })) throw conflict("Already a member");
    const [m] = await CompanyMember.create([{ companyId, userId: user!._id, roleKey: b.roleKey, driverId: b.driverId ?? undefined, customerId: b.customerId ?? undefined }]);
    if (b.driverId) await Driver.updateOne({ companyId, _id: b.driverId }, { userId: user!._id });
    await audit(companyId, actor(req.ctx), "member.added", { type: "member", id: m._id }, { email: b.email, role: b.roleKey });
    return { member: m, tempPassword };
  });
  res.status(201).json(r);
});

adminRoutes.patch("/members/:id", requirePerm("members.manage"), async (req, res) => {
  const b = body(req, z.object({ roleKey: z.string().optional(), status: z.enum(["active", "disabled"]).optional() }));
  const companyId = cid(req);
  const m = await CompanyMember.findOne({ companyId, _id: idParam(req) });
  if (!m) throw notFound("Member");
  if (String(m.userId) === req.ctx.userId) throw unprocessable("You can't change your own access", "self");
  if (b.roleKey && !(await Role.exists({ companyId, key: b.roleKey }))) throw badRequest("Unknown role");
  await tx(async () => {
    if (b.roleKey) m.roleKey = b.roleKey;
    if (b.status) m.status = b.status;
    await m.save();
    if (b.status === "disabled") await RefreshToken.updateMany({ userId: m.userId, companyId, revokedAt: null }, { revokedAt: new Date() });
    await audit(companyId, actor(req.ctx), "member.updated", { type: "member", id: m._id }, b);
  });
  res.json(m);
});

adminRoutes.get("/roles", requirePerm("members.manage", "roles.manage"), async (req, res) => {
  const roles = await Role.find({ companyId: cid(req) }).sort({ builtin: -1, name: 1 });
  const counts = await CompanyMember.aggregate([{ $match: { companyId: oid(cid(req)) } }, { $group: { _id: "$roleKey", n: { $sum: 1 } } }]);
  res.json({ roles: roles.map((r) => ({ ...r.toJSON(), members: counts.find((c) => c._id === r.key)?.n ?? 0 })), permissions: Object.entries(PERMISSIONS).map(([code, description]) => ({ code, module: code.split(".")[0], description })).filter((p) => p.code !== "platform.companies") });
});

const zRole = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).optional(), name: z.string().min(2).max(60), description: z.string().max(200).optional(), permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).max(100) });
adminRoutes.post("/roles", requirePerm("roles.manage"), async (req, res) => {
  const b = body(req, zRole);
  if (!b.key) throw badRequest("key is required");
  if (SYSTEM_ROLES[b.key] || (await Role.exists({ companyId: cid(req), key: b.key }))) throw conflict("A role with that key exists");
  const perms = b.permissions.filter((p) => p !== "platform.companies");
  const r = await tx(async () => {
    const [r] = await Role.create([{ companyId: cid(req), key: b.key, name: b.name, description: b.description, permissions: perms }]);
    await audit(cid(req), actor(req.ctx), "role.created", { type: "role", id: r._id }, { key: b.key, permissions: perms });
    return r;
  });
  res.status(201).json(r);
});
adminRoutes.put("/roles/:id", requirePerm("roles.manage"), async (req, res) => {
  const b = body(req, zRole);
  const r = await Role.findOne({ companyId: cid(req), _id: idParam(req) });
  if (!r) throw notFound("Role");
  if (r.builtin) throw unprocessable("Built-in roles can't be edited; create a custom role instead", "builtin");
  await tx(async () => {
    r.name = b.name; r.description = b.description; r.permissions = b.permissions.filter((p) => p !== "platform.companies");
    await r.save();
    await audit(cid(req), actor(req.ctx), "role.updated", { type: "role", id: r._id }, { permissions: r.permissions });
  });
  res.json(r);
});
adminRoutes.delete("/roles/:id", requirePerm("roles.manage"), async (req, res) => {
  const r = await Role.findOne({ companyId: cid(req), _id: idParam(req) });
  if (!r) throw notFound("Role");
  if (r.builtin) throw unprocessable("Built-in roles can't be deleted", "builtin");
  if (await CompanyMember.exists({ companyId: cid(req), roleKey: r.key })) throw unprocessable("Move its members to another role first", "in_use");
  await r.deleteOne();
  res.json({ ok: true });
});

// ---------- Platform (super admin) ----------
export const platformRoutes = Router();
platformRoutes.use(requirePerm("platform.companies"));

platformRoutes.get("/companies", async (_req, res) => {
  const companies = await Company.find().sort({ createdAt: 1 });
  const [members, shipments, active] = await Promise.all([
    crossTenant(CompanyMember.aggregate([{ $group: { _id: "$companyId", n: { $sum: 1 } } }])),
    crossTenant(Shipment.aggregate([{ $group: { _id: "$companyId", n: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, "$price.net", 0] } } } }])),
    crossTenant(Shipment.aggregate([{ $match: { status: { $in: ["assigned", "accepted", "picked_up", "in_transit", "out_for_delivery"] } } }, { $group: { _id: "$companyId", n: { $sum: 1 } } }])),
  ]);
  const f = (rows: any[], id: unknown) => rows.find((r) => String(r._id) === String(id));
  res.json({ companies: companies.map((c) => ({ ...c.toJSON(), members: f(members, c._id)?.n ?? 0, shipments: f(shipments, c._id)?.n ?? 0, deliveredRevenue: Math.round(f(shipments, c._id)?.revenue ?? 0), activeShipments: f(active, c._id)?.n ?? 0 })) });
});

platformRoutes.post("/companies", async (req, res) => {
  const b = body(req, z.object({ name: z.string().min(2).max(100), plan: z.enum(["starter", "growth", "enterprise"]).default("growth"), adminEmail: z.string().email(), adminName: z.string().min(2) }));
  const r = await setupCompany({ name: b.name, plan: b.plan, admin: { email: b.adminEmail, name: b.adminName } });
  res.status(201).json(r);
});

platformRoutes.patch("/companies/:id", async (req, res) => {
  const b = body(req, z.object({ status: z.enum(["active", "suspended"]).optional(), plan: z.enum(["starter", "growth", "enterprise"]).optional() }));
  const c = await Company.findByIdAndUpdate(idParam(req), b, { new: true });
  if (!c) throw notFound("Company");
  if (b.status === "suspended") await RefreshToken.updateMany({ companyId: c._id, revokedAt: null }, { revokedAt: new Date() });
  await audit(String(c._id), actor(req.ctx), `company.${b.status ?? "updated"}`, { type: "company", id: c._id }, b);
  res.json(c);
});
