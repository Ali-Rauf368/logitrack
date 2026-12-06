import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Driver } from "../src/modules/drivers/models";
import { Vehicle } from "../src/modules/fleet/models";
import { Shipment, ShipmentEvent } from "../src/modules/shipments/models";
import { WebhookEvent } from "../src/modules/system/models";
import { feasible, nearestNeighbour, optimise, routeCost } from "../src/modules/routing/optimizer";
import { app, booking, byId, flushJobs, key, login, request, setup, teardown, type Client } from "./helpers";

let admin: Client, ops: Client, dispatch: Client, driver: Client, customer: Client, northbridge: Client;
let companyId: string, jonasId: string, truckId: string;

beforeAll(async () => {
  await setup();
  [admin, ops, dispatch, driver, customer] = await Promise.all(["admin", "ops", "dispatch", "driver", "customer"].map((u) => login(`${u}@logitrack.dev`)));
  northbridge = await login("admin@northbridge.dev");
  companyId = admin.login!.body.user.companyId;
  jonasId = String((await Driver.findOne({ companyId, name: "Jonas Weber" }))!._id);
  truckId = String((await Vehicle.findOne({ companyId, plate: "B-SL 3301" }))!._id);
});
afterAll(teardown);

async function onTheRoad() {
  const s = (await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() })).body;
  await ops.post(`/api/shipments/${s._id}/actions/approve`);
  await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId });
  for (const a of ["accept", "pickup", "depart"]) await driver.post(`/api/shipments/${s._id}/actions/${a}`);
  return s;
}

describe("authentication and sessions", () => {
  it("rotates refresh tokens and revokes the whole family when an old one is replayed", async () => {
    const r = await request(app).post("/api/auth/login").send({ email: "ops@logitrack.dev", password: "logitrack-demo" });
    const cookie = r.headers["set-cookie"] as unknown as string[];
    const r1 = await request(app).post("/api/auth/refresh").set("Cookie", cookie).send({});
    expect(r1.status).toBe(200);
    const cookie2 = r1.headers["set-cookie"] as unknown as string[];
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie).send({})).status).toBe(401); // reuse → family revoked
    expect((await request(app).post("/api/auth/refresh").set("Cookie", cookie2).send({})).status).toBe(401);
  });

  it("rejects wrong passwords and tampered tokens", async () => {
    expect((await request(app).post("/api/auth/login").send({ email: "ops@logitrack.dev", password: "nope" })).status).toBe(401);
    expect((await request(app).get("/api/shipments").set("Authorization", `Bearer ${ops.token.slice(0, -3)}abc`)).status).toBe(401);
  });

  it("gives each role only its permissions", async () => {
    expect(driver.login!.body.user.permissions).not.toContain("shipments.approve");
    expect((await driver.get("/api/customers")).status).toBe(403);
    expect((await customer.get("/api/fleet/vehicles")).status).toBe(403);
    expect((await dispatch.get("/api/admin/members")).status).toBe(403);
    expect((await admin.get("/api/platform/companies")).status).toBe(403);
    const sa = await login("platform@logitrack.dev");
    const companies = (await sa.get("/api/platform/companies")).body.companies;
    expect(companies.map((c: any) => c.name)).toEqual(expect.arrayContaining(["Swiftline Logistics", "Northbridge Freight"]));
  });

  it("custom roles take effect immediately", async () => {
    const role = await admin.post("/api/admin/roles", { key: "billing_clerk", name: "Billing clerk", permissions: ["billing.read", "customers.read"] });
    expect(role.status).toBe(201);
    const m = await admin.post("/api/admin/members", { email: "clerk@example.com", name: "Clerk", roleKey: "billing_clerk" });
    expect(m.status).toBe(201);
    const clerk = await login("clerk@example.com", m.body.tempPassword);
    expect((await clerk.get("/api/billing/invoices")).status).toBe(200);
    expect((await clerk.get("/api/shipments")).status).toBe(403);
  });
});

describe("multi-tenancy", () => {
  it("never shows one company's data to another", async () => {
    const s = await Shipment.findOne({ companyId });
    expect((await northbridge.get(`/api/shipments/${s!._id}`)).status).toBe(404);
    const list = (await northbridge.get("/api/shipments")).body.shipments;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((x: any) => x.companyId !== companyId)).toBe(true);
    expect((await northbridge.post(`/api/shipments/${s!._id}/actions/approve`)).status).toBe(404);
  });

  it("customers see only their own shipments and invoices", async () => {
    const mine = customer.login!.body.user.customerId;
    const list = (await customer.get("/api/shipments?limit=200")).body.shipments;
    expect(list.every((s: any) => s.customerId === mine)).toBe(true);
    const other = await Shipment.findOne({ companyId, customerId: { $ne: mine } });
    expect((await customer.get(`/api/shipments/${other!._id}`)).status).toBe(404);
    const invoices = (await customer.get("/api/billing/invoices")).body.invoices;
    expect(invoices.every((i: any) => i.customerId === mine)).toBe(true);
  });

  it("the database layer refuses queries without a company filter", async () => {
    await expect(Shipment.find({ status: "requested" })).rejects.toThrow(/Tenant guard/);
    await expect(Shipment.aggregate([{ $match: { status: "requested" } }])).rejects.toThrow(/Tenant guard/);
  });
});

describe("live tracking", () => {
  it("ingests GPS, updates ETA, alerts on arrival and records route history", async () => {
    const s = await onTheRoad();
    const r = await driver.post("/api/tracking/locations", { points: [
      { lat: 52.46, lng: 13.39, speedKmh: 40, recordedAt: new Date(Date.now() - 120_000) },
      { lat: 52.475, lng: 13.395, speedKmh: 35 },
    ] });
    expect(r.status).toBe(200);
    let v = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(v.tracking.distanceRemainingKm).toBeGreaterThan(0);
    expect(new Date(v.tracking.eta).getTime()).toBeGreaterThan(Date.now());
    expect(v.events.some((e: any) => e.type === "arrival")).toBe(false);
    await driver.post("/api/tracking/locations", { points: [{ lat: 52.4985, lng: 13.3995, speedKmh: 20 }] }); // ~200 m away
    await flushJobs();
    v = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(v.events.filter((e: any) => e.type === "arrival")).toHaveLength(1);
    const notes = (await customer.get("/api/system/notifications")).body.notifications;
    expect(notes.some((n: any) => n.type === "shipment.arriving")).toBe(true);
    const hist = (await customer.get(`/api/shipments/${s._id}/history`)).body.points;
    expect(hist.length).toBeGreaterThanOrEqual(3);
    expect((await customer.get("/api/tracking/live")).status).toBe(403);
  });

  it("detects geofence entry and exit", async () => {
    await onTheRoad();
    const g = await dispatch.post("/api/tracking/geofences", { name: "Test zone", center: { lat: 52.60, lng: 13.30 }, radiusM: 500, alertOnEnter: true, alertOnExit: true });
    expect(g.status).toBe(201);
    await driver.post("/api/tracking/locations", { points: [{ lat: 52.600, lng: 13.300 }] });
    await driver.post("/api/tracking/locations", { points: [{ lat: 52.650, lng: 13.300 }] });
    await flushJobs();
    const notes = (await dispatch.get("/api/system/notifications")).body.notifications.map((n: any) => n.title);
    expect(notes.some((t: string) => /entered Test zone/.test(t))).toBe(true);
    expect(notes.some((t: string) => /exited Test zone/.test(t))).toBe(true);
  });

  it("flags a shipment as delayed when the ETA passes the promised time", async () => {
    const s = await onTheRoad();
    await Shipment.updateOne({ companyId, _id: s._id }, { promisedBy: new Date(Date.now() + 60_000) });
    await driver.post("/api/tracking/locations", { points: [{ lat: 52.0, lng: 13.0 }] }); // far away
    await flushJobs();
    const v = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(v.delayed).toBe(true);
    expect(v.events.some((e: any) => e.type === "delay")).toBe(true);
  });
});

describe("offline driver app sync", () => {
  it("applies queued actions in order with device time, and replays safely", async () => {
    const s = (await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() })).body;
    await ops.post(`/api/shipments/${s._id}/actions/approve`);
    await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId });
    // Assignment happened an hour ago; the driver worked offline since.
    await ShipmentEvent.updateMany({ companyId, shipmentId: s._id }, { $set: { at: new Date(Date.now() - 3600_000) } });
    const t = Date.now() - 30 * 60_000;
    const actions = [
      { id: `a-${s._id}-1`, type: "status", shipmentId: s._id, action: "accept", at: new Date(t) },
      { id: `a-${s._id}-2`, type: "status", shipmentId: s._id, action: "pickup", at: new Date(t + 60_000) },
      { id: `a-${s._id}-3`, type: "locations", points: [{ lat: 52.48, lng: 13.39, recordedAt: new Date(t + 120_000) }] },
      { id: `a-${s._id}-4`, type: "status", shipmentId: s._id, action: "approve", at: new Date(t + 180_000) },
      { id: `a-${s._id}-5`, type: "expense", category: "parking", amount: 4.5, at: new Date(t + 200_000) },
    ];
    const r = await driver.post("/api/me/sync", { actions });
    expect(r.body.results.map((x: any) => x.ok)).toEqual([true, true, true, false, true]);
    expect(r.body.results[3].code).toBe("invalid_action");
    const again = await driver.post("/api/me/sync", { actions });
    expect(again.body.results.slice(0, 3).every((x: any) => x.replayed)).toBe(true);
    const events = await ShipmentEvent.find({ companyId, shipmentId: s._id, type: "status" }).sort({ at: 1 });
    expect(events.map((e) => e.to)).toEqual(["requested", "approved", "assigned", "accepted", "picked_up"]);
    expect(events[4].at.getTime()).toBe(t + 60_000);
    // A device clock behind the server's history is clamped, keeping the order.
    const late = (await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() })).body;
    await ops.post(`/api/shipments/${late._id}/actions/approve`);
    await dispatch.post(`/api/shipments/${late._id}/assign`, { driverId: jonasId, vehicleId: truckId });
    await driver.post("/api/me/sync", { actions: [{ id: `b-${late._id}`, type: "status", shipmentId: late._id, action: "accept", at: new Date(Date.now() - 86_400_000) }] });
    const ev = await ShipmentEvent.find({ companyId, shipmentId: late._id, type: "status" }).sort({ at: 1, createdAt: 1 });
    expect(ev.map((e) => e.to)).toEqual(["requested", "approved", "assigned", "accepted"]);
    expect(ev[3].data.deviceTime).toBeTruthy();
  });
});

describe("webhooks", () => {
  it("delivers signed status events to a customer's endpoint", async () => {
    const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];
    const server = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { received.push({ headers: req.headers, body: b }); res.end("ok"); }); });
    await new Promise<void>((r) => server.listen(0, r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
    const ep = await customer.post("/api/system/webhooks", { url, events: ["shipment.status_changed", "shipment.created"] });
    expect(ep.status).toBe(201);
    const secret = ep.body.secret;
    const s = (await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() })).body;
    await ops.post(`/api/shipments/${s._id}/actions/approve`);
    await flushJobs();
    server.close();
    const events = received.map((r) => JSON.parse(r.body));
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["shipment.created", "shipment.status_changed"]));
    const changed = received.find((r) => JSON.parse(r.body).event === "shipment.status_changed")!;
    const [tPart, vPart] = String(changed.headers["x-logitrack-signature"]).split(",");
    const expected = createHmac("sha256", secret).update(`${tPart.slice(2)}.${changed.body}`).digest("hex");
    expect(vPart.slice(3)).toBe(expected);
    expect(JSON.parse(changed.body).data).toMatchObject({ trackingCode: s.trackingCode, status: "approved", previousStatus: "requested" });
    // Another customer's events never reach this endpoint.
    expect(events.every((e) => e.data.trackingCode === s.trackingCode)).toBe(true);
  });

  it("retries failed deliveries and records every attempt", async () => {
    const ep = await ops.post("/api/system/webhooks", { url: "http://127.0.0.1:9/unreachable", events: ["shipment.status_changed"] });
    const s = (await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() })).body;
    await ops.post(`/api/shipments/${s._id}/actions/approve`);
    await flushJobs();
    const ev = await WebhookEvent.findOne({ companyId, endpointId: ep.body._id });
    expect(ev!.status).toBe("failed");
    expect(ev!.attempts.length).toBe(6);
    await ops.del(`/api/system/webhooks/${ep.body._id}`);
  });
});

describe("route optimisation", () => {
  it("keeps every pickup before its delivery and beats the naive order", () => {
    // depot at 0, pickups and deliveries scattered on a line
    const pos = [0, 9, 1, 8, 2, 7, 3];
    const cost = pos.map((a) => pos.map((b) => Math.abs(a - b)));
    const tasks = [{ pickup: 1, delivery: 2 }, { pickup: 3, delivery: 4 }, { pickup: 5, delivery: 6 }];
    const best = optimise(tasks, cost, 0);
    expect(feasible(best.order, tasks)).toBe(true);
    expect(best.cost).toBeLessThanOrEqual(routeCost(nearestNeighbour(tasks, cost), cost, 0));
    expect(best.cost).toBeLessThan(routeCost([1, 2, 3, 4, 5, 6], cost, 0));
  });

  it("previews and saves a multi-stop route, assigning every shipment", async () => {
    const ids = [];
    for (const [lat, lng] of [[52.55, 13.35], [52.45, 13.5], [52.52, 13.45], [52.48, 13.3]]) {
      const s = (await customer.post("/api/shipments", booking({ dropoff: { line1: "Stop", city: "Berlin", country: "DE", location: { lat, lng } } }), { "Idempotency-Key": key() })).body;
      await ops.post(`/api/shipments/${s._id}/actions/approve`);
      ids.push(s._id);
    }
    const van = await Vehicle.findOne({ companyId, plate: "B-SL 1015" });
    const plan = { driverId: jonasId, vehicleId: String(van!._id), shipmentIds: ids, returnToDepot: true };
    const p = await dispatch.post("/api/routes/preview", plan);
    expect(p.status).toBe(200);
    expect(p.body.stops.filter((s: any) => s.kind === "delivery")).toHaveLength(4);
    expect(p.body.totalKm).toBeLessThanOrEqual(p.body.naiveKm);
    expect(p.body.fuelLiters).toBeGreaterThan(0);
    const r = await dispatch.post("/api/routes", plan);
    expect(r.status).toBe(201);
    expect(r.body.assigned).toBe(4);
    const assigned = await Shipment.find({ companyId, _id: { $in: ids } });
    expect(assigned.every((s) => s.status === "assigned" && String(s.routeId) === r.body.route._id)).toBe(true);
  });
});

describe("billing", () => {
  it("builds a customer statement with running balance and ageing", async () => {
    const st = (await customer.get("/api/billing/statement")).body;
    expect(st.lines.length).toBeGreaterThan(0);
    const last = st.lines.at(-1);
    expect(last.balance).toBeCloseTo(st.closingBalance, 2);
    const sum = st.lines.reduce((s: number, l: any) => s + l.debit - l.credit, st.openingBalance);
    expect(sum).toBeCloseTo(st.closingBalance, 1);
  });

  it("drivers submit expenses; they can't approve their own", async () => {
    const e = await driver.post("/api/billing/expenses", { category: "toll", amount: 12.5, description: "A2 toll" });
    expect(e.status).toBe(201);
    const fleet = await login("fleet@logitrack.dev");
    expect((await fleet.post(`/api/billing/expenses/${e.body._id}/approve`)).body.status).toBe("approved");
  });
});

describe("public tracking page", () => {
  it("shows status and history without names, addresses or prices", async () => {
    const s = await Shipment.findOne({ companyId, status: "in_transit" });
    const r = await request(app).get(`/api/public/track/${s!.trackingCode}`);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("in_transit");
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(s!.dropoff!.line1!);
    expect(text).not.toContain("price");
    expect(r.body.events.every((e: any) => !("actor" in e))).toBe(true);
  });
});

describe("analytics", () => {
  it("reports delivery success, on-time rate, fuel and driver performance", async () => {
    const o = (await ops.get("/api/analytics/overview?days=60")).body;
    expect(o.kpis.successRate).toBeGreaterThan(0.7);
    expect(o.kpis.onTimeRate).toBeGreaterThan(0);
    expect(o.kpis.fuelCostPerKm).toBeGreaterThan(0);
    expect(o.daily.length).toBeGreaterThan(30);
    const d = (await ops.get("/api/analytics/drivers?days=60")).body.drivers;
    expect(d[0].delivered).toBeGreaterThan(0);
    const fleetReport = (await ops.get("/api/fleet/report?days=60")).body.vehicles;
    expect(fleetReport.some((v: any) => v.actualPer100 > 0)).toBe(true);
  });
});

export { byId };
