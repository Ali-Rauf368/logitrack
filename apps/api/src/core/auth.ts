import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { SignJWT, jwtVerify } from "jose";
import type { Types } from "mongoose";
import { env } from "../config/env";
import { Company, CompanyMember, RefreshToken, Role, User } from "../modules/identity/models";
import { forbidden, unauthorized } from "./errors";
import type { Permission } from "./permissions";

export interface Ctx {
  userId: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  companyId: string | null;
  companyName: string | null;
  role: string | null;
  permissions: Set<string>;
  driverId: string | null;
  customerId: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { ctx: Ctx } }
}

export const REFRESH_COOKIE = "lt_refresh";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function signAccess(userId: string, companyId: string | null) {
  return new SignJWT({ cid: companyId }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime(`${env.accessTtlSec}s`).sign(env.jwtSecret);
}

export async function issueRefresh(userId: Types.ObjectId | string, companyId: string | null, meta: { ua?: string; ip?: string }, family: string = randomUUID()) {
  const token = randomBytes(48).toString("base64url");
  await RefreshToken.create({ userId, companyId, family, tokenHash: sha(token), expiresAt: new Date(Date.now() + env.refreshTtlDays * 864e5), userAgent: meta.ua?.slice(0, 200), ip: meta.ip });
  return token;
}

/** Rotates a refresh token. Presenting an already-rotated token revokes the family. */
export async function rotateRefresh(token: string, meta: { ua?: string; ip?: string }, switchTo?: string | null) {
  const row = await RefreshToken.findOne({ tokenHash: sha(token) });
  if (!row || row.expiresAt < new Date()) throw unauthorized("Session expired");
  if (row.revokedAt) {
    await RefreshToken.updateMany({ family: row.family, revokedAt: null }, { revokedAt: new Date() });
    throw unauthorized("Session revoked");
  }
  const companyId = switchTo !== undefined ? switchTo : row.companyId ? String(row.companyId) : null;
  const next = await issueRefresh(row.userId, companyId, meta, row.family);
  row.revokedAt = new Date();
  row.replacedBy = sha(next);
  await row.save();
  return { userId: String(row.userId), companyId, refresh: next };
}

export async function revokeRefresh(token: string) {
  const row = await RefreshToken.findOne({ tokenHash: sha(token) });
  if (row) await RefreshToken.updateMany({ family: row.family, revokedAt: null }, { revokedAt: new Date() });
}

export async function buildCtx(userId: string, companyId: string | null): Promise<Ctx> {
  const user = await User.findById(userId);
  if (!user || user.disabled) throw unauthorized("Account disabled");
  const base: Ctx = { userId, name: user.name, email: user.email, isSuperAdmin: user.isSuperAdmin, companyId: null, companyName: null, role: null, permissions: new Set(), driverId: null, customerId: null };
  if (user.isSuperAdmin) base.permissions.add("platform.companies");
  if (!companyId) return base;
  const [member, company] = await Promise.all([CompanyMember.findOne({ companyId, userId, status: "active" }), Company.findById(companyId)]);
  if (!company) throw unauthorized("Company not found");
  if (!member && !user.isSuperAdmin) throw unauthorized("You are no longer a member of this company");
  if (company.status !== "active" && !user.isSuperAdmin) throw forbidden("This company's account is suspended");
  const roleKey = member?.roleKey ?? "company_admin";
  const role = await Role.findOne({ companyId, key: roleKey });
  return {
    ...base, companyId, companyName: company.name, role: roleKey,
    permissions: new Set([...base.permissions, ...(role?.permissions ?? [])]),
    driverId: member?.driverId ? String(member.driverId) : null,
    customerId: member?.customerId ? String(member.customerId) : null,
  };
}

export async function verifyAccess(token: string) {
  try {
    const { payload } = await jwtVerify(token, env.jwtSecret);
    return { userId: payload.sub!, companyId: (payload.cid as string | null) ?? null };
  } catch { throw unauthorized("Session expired"); }
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) throw unauthorized();
  const { userId, companyId } = await verifyAccess(h.slice(7));
  req.ctx = await buildCtx(userId, companyId);
  if (req.ctx.companyId) void CompanyMember.updateOne({ companyId: req.ctx.companyId, userId, $or: [{ lastSeenAt: null }, { lastSeenAt: { $lt: new Date(Date.now() - 60_000) } }] }, { lastSeenAt: new Date() }).catch(() => undefined);
  next();
}

export const can = (ctx: Ctx, p: Permission) => ctx.permissions.has(p);

export function requirePerm(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!perms.some((p) => req.ctx.permissions.has(p))) throw forbidden();
    next();
  };
}

/** Tenant routes need a selected company. */
export function requireCompany(req: Request, _res: Response, next: NextFunction) {
  if (!req.ctx.companyId) throw forbidden("Select a company first");
  next();
}

export const cid = (req: Request) => req.ctx.companyId!;
export const actor = (ctx: Ctx) => ({ userId: ctx.userId, name: ctx.name, role: ctx.role ?? (ctx.isSuperAdmin ? "super_admin" : "") });
export type Actor = ReturnType<typeof actor>;
export const SYSTEM_ACTOR: Actor = { userId: "000000000000000000000000", name: "System", role: "system" };
