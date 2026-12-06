import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { ALL_PERMISSIONS, PERMISSIONS, SYSTEM_ROLES } from "../../core/permissions";
import { tx } from "../../infra/db";
import { Company, CompanyMember, PermissionModel, Role, User } from "./models";

/** Keeps the permission catalog and every company's built-in roles in step with the code. */
export async function syncPermissions() {
  await PermissionModel.bulkWrite(ALL_PERMISSIONS.map((p) => ({ updateOne: { filter: { _id: p }, update: { module: p.split(".")[0], description: PERMISSIONS[p] }, upsert: true } })));
  await PermissionModel.deleteMany({ _id: { $nin: ALL_PERMISSIONS } });
  for (const c of await Company.find({}, { _id: 1 })) await ensureRoles(String(c._id));
}

export async function ensureRoles(companyId: string) {
  await Role.bulkWrite(Object.entries(SYSTEM_ROLES).map(([key, r]) => ({ updateOne: { filter: { companyId, key }, update: { $set: { name: r.name, description: r.description, permissions: r.permissions, builtin: true } }, upsert: true } })));
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

export async function setupCompany(input: { name: string; plan?: "starter" | "growth" | "enterprise"; admin: { email: string; name: string; password?: string } }) {
  return tx(async () => {
    let slug = slugify(input.name);
    if (await Company.exists({ slug })) slug = `${slug}-${randomBytes(2).toString("hex")}`;
    const [company] = await Company.create([{ name: input.name, slug, plan: input.plan ?? "growth" }]);
    await ensureRoles(String(company._id));
    let user = await User.findOne({ email: input.admin.email.toLowerCase() });
    let tempPassword: string | null = null;
    if (!user) {
      tempPassword = input.admin.password ?? randomBytes(9).toString("base64url");
      [user] = await User.create([{ email: input.admin.email, name: input.admin.name, passwordHash: await bcrypt.hash(tempPassword, 10) }]);
    }
    await CompanyMember.create([{ companyId: company._id, userId: user._id, roleKey: "company_admin" }]);
    return { company, adminUserId: user._id, tempPassword: input.admin.password ? null : tempPassword };
  });
}
