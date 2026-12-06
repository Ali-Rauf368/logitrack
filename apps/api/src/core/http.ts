import type { Request } from "express";
import { z, type ZodTypeAny } from "zod";
import { isOid } from "../infra/db";
import { badRequest } from "./errors";

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw badRequest(`${issue.path.join(".") || "body"}: ${issue.message}`, r.error.flatten());
  }
  return r.data;
}
export const body = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.body ?? {});
export const query = <T extends ZodTypeAny>(req: Request, schema: T) => parse(schema, req.query);

export function idParam(req: Request, name = "id") {
  const v = req.params[name];
  if (!isOid(v)) throw badRequest(`Invalid ${name}`);
  return v;
}

export const zId = z.string().regex(/^[a-f0-9]{24}$/i, "must be an id");
export const zLatLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const zAddress = z.object({
  line1: z.string().min(2).max(200), city: z.string().min(1).max(100), postcode: z.string().max(20).optional().default(""), country: z.string().length(2).default("DE"),
  location: zLatLng, contactName: z.string().max(100).optional(), contactPhone: z.string().max(40).optional(), notes: z.string().max(500).optional(),
});
export const zPage = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50) });
export const money = (n: number) => Math.round(n * 100) / 100;
