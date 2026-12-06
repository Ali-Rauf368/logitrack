import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app";
import { connectDb } from "../src/infra/db";
import { flushJobs } from "../src/infra/queue";
import { syncPermissions } from "../src/modules/identity/setup";
import { DEMO_PASSWORD, seedDemo } from "../src/seed/demo";

export const app = createApp();
let ready: Promise<void> | null = null;

/** One seeded database per test file (each file runs in a fresh module registry). */
export function setup() {
  ready ??= (async () => {
    await connectDb(process.env.MONGO_URL!, `lt_${process.pid}_${Math.random().toString(36).slice(2, 8)}`);
    await mongoose.connection.syncIndexes();
    await syncPermissions();
    await seedDemo();
  })();
  return ready;
}
export const teardown = async () => { await flushJobs(); await mongoose.connection.dropDatabase().catch(() => undefined); await mongoose.disconnect(); };

export async function login(email: string, password = DEMO_PASSWORD) {
  const r = await request(app).post("/api/auth/login").send({ email, password });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.body)}`);
  return as(r.body.accessToken, r);
}

export function as(token: string, loginRes?: request.Response) {
  const auth = (t: request.Test) => t.set("Authorization", `Bearer ${token}`);
  return {
    token, login: loginRes,
    get: (u: string) => auth(request(app).get(u)),
    post: (u: string, body: object = {}, headers: Record<string, string> = {}) => auth(request(app).post(u)).set(headers).send(body),
    patch: (u: string, body: object = {}) => auth(request(app).patch(u)).send(body),
    put: (u: string, body: object = {}) => auth(request(app).put(u)).send(body),
    del: (u: string) => auth(request(app).delete(u)),
  };
}
export type Client = ReturnType<typeof as>;

export const key = () => `test-${Math.random().toString(36).slice(2)}-${Date.now()}`;
export const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
export { flushJobs, request };

export const dropoff = (lat = 52.5, lng = 13.4) => ({ line1: "Teststraße 1", city: "Berlin", postcode: "10115", country: "DE", location: { lat, lng }, contactName: "Test Person" });
export const booking = (extra: object = {}) => ({ serviceLevel: "express", dropoff: dropoff(), items: [{ description: "Box", quantity: 2, weightKg: 5, lengthCm: 40, widthCm: 30, heightCm: 30 }], ...extra });

/** Test-only lookup by id across tenants (the tenant guard rightly refuses unscoped queries). */
export const byId = (Model: any, id: unknown): Promise<any> => (Model as any).findOne({ _id: id }).setOptions({ allTenants: true });
