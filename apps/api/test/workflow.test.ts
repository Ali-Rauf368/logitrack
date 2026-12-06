import { Customer } from "../src/modules/customers/models";
import { Driver } from "../src/modules/drivers/models";
import { Vehicle } from "../src/modules/fleet/models";
import { Invoice } from "../src/modules/billing/models";
import { Shipment, ShipmentEvent } from "../src/modules/shipments/models";
import { PNG, booking, byId, dropoff, flushJobs, key, login, setup, teardown, type Client } from "./helpers";

let customer: Client, ops: Client, dispatch: Client, driver: Client, driver2: Client, warehouse: Client, fleet: Client;
let jonasId: string, aylinId: string, truckId: string, vanId: string;

beforeAll(async () => {
  await setup();
  [customer, ops, dispatch, driver, driver2, warehouse, fleet] = await Promise.all(["customer", "ops", "dispatch", "driver", "driver2", "warehouse", "fleet"].map((u) => login(`${u}@logitrack.dev`)));
  const companyId = customer.login!.body.user.companyId;
  jonasId = String((await Driver.findOne({ companyId, name: "Jonas Weber" }))!._id);
  aylinId = String((await Driver.findOne({ companyId, name: "Aylin Demir" }))!._id);
  truckId = String((await Vehicle.findOne({ companyId, plate: "B-SL 3301" }))!._id); // Jonas's truck (class C)
  vanId = String((await Vehicle.findOne({ companyId, plate: "B-SL 1015" }))!._id);
});
afterAll(teardown);

async function book(extra: object = {}) {
  const r = await customer.post("/api/shipments", booking(extra), { "Idempotency-Key": key() });
  expect(r.status).toBe(201);
  return r.body;
}
const act = (c: Client, id: string, action: string, body: object = {}) => c.post(`/api/shipments/${id}/actions/${action}`, body);

describe("booking", () => {
  it("quotes on the server: distance, volumetric weight, service level, VAT", async () => {
    const r = await customer.post("/api/shipments/quote", booking());
    expect(r.status).toBe(200);
    const p = r.body.price;
    expect(r.body.chargeableKg).toBeGreaterThan(r.body.weightKg); // 40×30×30/5000 = 7.2 kg > 5 kg per box
    expect(p.serviceMultiplier).toBe(1.5);
    expect(p.total).toBeCloseTo(p.net + p.tax, 2);
  });

  it("is idempotent: a retry returns the same shipment; reusing the key for another body is refused", async () => {
    const k = key();
    const a = await customer.post("/api/shipments", booking(), { "Idempotency-Key": k });
    const b = await customer.post("/api/shipments", booking(), { "Idempotency-Key": k });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    expect(b.body._id).toBe(a.body._id);
    expect(await Shipment.countDocuments({ companyId: a.body.companyId, _id: a.body._id })).toBe(1);
    const c = await customer.post("/api/shipments", booking({ reference: "other" }), { "Idempotency-Key": k });
    expect(c.status).toBe(409);
    expect((await customer.post("/api/shipments", booking())).status).toBe(400); // key required
  });

  it("ignores a client-supplied price and customer", async () => {
    const other = await Customer.findOne({ companyId: customer.login!.body.user.companyId, code: "NORDLICHT" });
    const s = await book({ price: { total: 0.01 }, customerId: String(other!._id) });
    expect(s.price.total).toBeGreaterThan(1);
    expect(s.customerId).toBe(customer.login!.body.user.customerId);
  });
});

describe("the full happy path, with every step recorded", () => {
  it("book → approve → assign → accept → pickup → transit → out for delivery → POD → invoice → card payment", async () => {
    const s = await book();
    expect(s.status).toBe("requested");
    expect((await act(customer, s._id, "approve")).status).toBe(403); // customers can't approve
    expect((await act(ops, s._id, "approve")).body.status).toBe("approved");

    const a = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId });
    expect(a.status).toBe(200);
    expect(a.body.shipment.status).toBe("assigned");
    expect((await act(driver2, s._id, "accept")).status).toBe(404); // not her shipment

    for (const [action, status] of [["accept", "accepted"], ["pickup", "picked_up"], ["depart", "in_transit"], ["out_for_delivery", "out_for_delivery"]] as const) {
      const r = await act(driver, s._id, action, { location: { lat: 52.49, lng: 13.39 } });
      expect(r.status).toBe(200);
      expect(r.body.status).toBe(status);
    }
    const noPod = await driver.post(`/api/shipments/${s._id}/deliver`, { recipientName: "R. Recipient" });
    expect(noPod.status).toBe(422);
    const d = await driver.post(`/api/shipments/${s._id}/deliver`, { recipientName: "R. Recipient", signature: PNG, location: { lat: 52.5001, lng: 13.4001 } });
    expect(d.status).toBe(200);
    expect(d.body.status).toBe("delivered");
    expect(d.body.pod.flagged).toBe(false);
    expect(d.body.pod.signatureKey).toMatch(new RegExp(`^${s.companyId}/pod/`));

    await flushJobs();
    const companyId = s.companyId;
    const events = await ShipmentEvent.find({ companyId, shipmentId: s._id }).sort({ at: 1 });
    expect(events.filter((e) => e.type === "status").map((e) => e.to)).toEqual(["requested", "approved", "assigned", "accepted", "picked_up", "in_transit", "out_for_delivery", "delivered"]);
    for (const e of events) { expect(e.actor?.name).toBeTruthy(); expect(e.at).toBeInstanceOf(Date); }
    expect(events.every((e) => e.published)).toBe(true);

    // Step 10: invoice generated asynchronously, paid by card (idempotent).
    const inv = await Invoice.findOne({ companyId, "lines.shipmentId": s._id });
    expect(inv).toBeTruthy();
    const k = key();
    const pay = await customer.post(`/api/billing/invoices/${inv!._id}/payments`, { method: "card", cardToken: "tok_visa" }, { "Idempotency-Key": k });
    expect(pay.status).toBe(201);
    const again = await customer.post(`/api/billing/invoices/${inv!._id}/payments`, { method: "card", cardToken: "tok_visa" }, { "Idempotency-Key": k });
    expect(again.body._id).toBe(pay.body._id);
    await flushJobs();
    const paid = await byId(Invoice, inv!._id);
    expect(paid!.status).toBe("paid");
    expect(paid!.amountPaid).toBe(inv!.total);
  });

  it("the customer sees their history without staff names", async () => {
    const s = await book();
    await act(ops, s._id, "approve");
    const v = await customer.get(`/api/shipments/${s._id}`);
    expect(v.body.events.find((e: any) => e.to === "approved").actor).toEqual({ name: "LogiTrack team" });
  });
});

describe("exceptions", () => {
  async function onTheRoad(driverId = jonasId, vehicleId = truckId, who = driver) {
    const s = await book();
    await act(ops, s._id, "approve");
    const a = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId, vehicleId });
    if (a.status !== 200) throw new Error(`assign failed: ${JSON.stringify(a.body)}`);
    for (const a of ["accept", "pickup", "depart"]) {
      const r = await act(who, s._id, a);
      if (r.status !== 200) throw new Error(`${a} failed: ${JSON.stringify(r.body)}`);
    }
    return s;
  }

  it("driver cancels an assignment: a reason is required and the shipment returns to dispatch", async () => {
    const s = await book();
    await act(ops, s._id, "approve");
    await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId });
    expect((await act(driver, s._id, "decline")).status).toBe(422);
    const r = await act(driver, s._id, "decline", { reason: "Van too small for this load" });
    expect(r.body.status).toBe("approved");
    expect(r.body.driverId).toBeNull();
    expect(r.body.exception.type).toBe("driver_cancelled");
    const e = r.body.events.at(-1);
    expect(e).toMatchObject({ from: "assigned", to: "approved", reason: "Van too small for this load" });
    expect(e.actor.name).toBe("Jonas Weber");
  });

  it("vehicle breaks down: loads on board go on hold, vehicle out of service, reassignment resumes the trip", async () => {
    const s = await onTheRoad();
    const b = await driver.post(`/api/fleet/vehicles/${truckId}/breakdown`, { description: "Engine warning light, losing power", location: { lat: 52.45, lng: 13.38 } });
    expect(b.status).toBe(200);
    expect(b.body.onHold).toBeGreaterThanOrEqual(1);
    const held = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(held.status).toBe("on_hold");
    expect(held.exception.reason).toMatch(/breakdown/i);
    expect((await byId(Vehicle, truckId))!.status).toBe("out_of_service");
    // The broken truck can't be assigned again.
    expect((await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId })).status).toBe(422);
    const r = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: vanId, reason: "Replacement van after breakdown" });
    expect(r.status).toBe(200);
    expect(r.body.shipment.status).toBe("in_transit");
    expect(r.body.shipment.vehicleId).toBe(vanId);
    await Vehicle.updateOne({ _id: truckId }, { status: "available" }).setOptions({ allTenants: true });
  });

  it("customer changes the delivery address: price recalculated, blocked once out for delivery", async () => {
    const s = await book();
    const far = { ...dropoff(52.39, 13.06), city: "Potsdam" };
    const r = await customer.post(`/api/shipments/${s._id}/address`, { dropoff: far, reason: "Deliver to our Potsdam store" });
    expect(r.status).toBe(200);
    expect(r.body.dropoff.city).toBe("Potsdam");
    expect(r.body.price.total).toBeGreaterThan(s.price.total);
    const e = r.body.events.find((x: any) => x.type === "address_change");
    expect(e.data.priceDifference).toBeCloseTo(r.body.price.total - s.price.total, 2);

    const t = await onTheRoad();
    await act(driver, t._id, "out_for_delivery");
    expect((await customer.post(`/api/shipments/${t._id}/address`, { dropoff: far, reason: "late change" })).status).toBe(422);
  });

  it("shipment delayed: flagged by the delay check and the customer is told", async () => {
    const s = await book();
    await Shipment.updateOne({ companyId: s.companyId, _id: s._id }, { promisedBy: new Date(Date.now() - 60_000) });
    const { runJobNow } = await import("../src/infra/queue");
    await runJobNow("shipments.detect_delays");
    await flushJobs();
    const v = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(v.delayed).toBe(true);
    expect(v.events.some((e: any) => e.type === "delay")).toBe(true);
    const notes = (await customer.get("/api/system/notifications")).body.notifications;
    expect(notes.some((n: any) => n.type === "shipment.delayed" && n.title.includes(s.trackingCode))).toBe(true);
  });

  it("unsuccessful delivery attempts: rescheduled, then returned to sender automatically after the limit", async () => {
    const s = await onTheRoad();
    for (let i = 1; i <= 3; i++) {
      expect((await act(driver, s._id, "out_for_delivery")).status).toBe(200);
      const f = await act(driver, s._id, "fail_attempt", { reason: "Nobody home" });
      expect(f.status).toBe(200);
      if (i < 3) {
        expect(f.body.status).toBe("failed_attempt");
        expect((await act(dispatch, s._id, "reschedule", { reason: "Try again tomorrow" })).body.status).toBe("in_transit");
      } else expect(f.body.status).toBe("returning");
    }
    const v = (await ops.get(`/api/shipments/${s._id}`)).body;
    expect(v.attempts).toBe(3);
    expect(v.events.at(-1)).toMatchObject({ to: "returning", reason: "Delivery failed 3 times" });
    expect(v.events.at(-1).actor.role).toBe("system");
  });

  it("damage: minor damage is logged and delivery continues; total damage ends it", async () => {
    const s = await onTheRoad();
    const minor = await driver.post(`/api/shipments/${s._id}/damage`, { severity: "minor", description: "Dented corner on one box", photo: PNG });
    expect(minor.body.status).toBe("in_transit");
    expect(minor.body.damage.photoKey).toBeTruthy();
    const total = await ops.post(`/api/shipments/${s._id}/damage`, { severity: "total", description: "Forklift accident at crossdock" });
    expect(total.body.status).toBe("damaged");
  });

  it("lost after invoicing: the invoice is credited in full", async () => {
    const s = await onTheRoad();
    await act(driver, s._id, "out_for_delivery");
    await driver.post(`/api/shipments/${s._id}/deliver`, { recipientName: "X", signature: PNG, location: { lat: 52.5, lng: 13.4 } });
    await flushJobs();
    // e.g. delivered to the wrong person: ops marks it lost via the data fix path (status back to in transit)
    await Shipment.updateOne({ companyId: s.companyId, _id: s._id }, { status: "in_transit" });
    const r = await act(ops, s._id, "lost", { reason: "Recipient denies receiving the goods" });
    expect(r.body.status).toBe("lost");
    await flushJobs();
    const inv = await Invoice.findOne({ companyId: s.companyId, "lines.shipmentId": s._id });
    expect(inv!.credited).toBeCloseTo(inv!.total!, 2);
    expect(inv!.status).toBe("void");
    expect(await Invoice.countDocuments({ companyId: s.companyId, creditFor: inv!._id })).toBe(1);
  });

  it("refuses transitions that skip steps or come from the wrong person", async () => {
    const s = await book();
    expect((await act(driver, s._id, "pickup")).status).toBe(404); // not assigned to him
    expect((await act(ops, s._id, "depart")).status).toBe(422);    // wrong state
    expect((await act(warehouse, s._id, "approve")).status).toBe(403);
    expect((await act(ops, s._id, "reject")).status).toBe(422);    // reason required
    expect((await act(ops, s._id, "reject", { reason: "Outside service area" })).body.status).toBe("rejected");
    expect((await act(ops, s._id, "approve")).status).toBe(422);
  });
});

describe("payment failure", () => {
  it("a declined card leaves the invoice open; repeated failures put the account on credit hold", async () => {
    const companyId = customer.login!.body.user.companyId;
    const custId = customer.login!.body.user.customerId;
    const inv = await Invoice.findOne({ companyId, customerId: custId, status: "issued", kind: "invoice" });
    expect(inv).toBeTruthy();
    for (let i = 0; i < 3; i++) {
      const r = await customer.post(`/api/billing/invoices/${inv!._id}/payments`, { method: "card", cardToken: "tok_declined" }, { "Idempotency-Key": key() });
      expect(r.status).toBe(201);
      await flushJobs();
    }
    expect((await byId(Invoice, inv!._id))!.status).toBe("issued");
    const c = await byId(Customer, custId);
    expect(c!.creditHold).toBe(true);
    const blocked = await customer.post("/api/shipments", booking(), { "Idempotency-Key": key() });
    expect(blocked.status).toBe(422);
    expect(blocked.body.code).toBe("credit_hold");
    const notes = (await customer.get("/api/system/notifications")).body.notifications;
    expect(notes.some((n: any) => n.type === "payment.failed")).toBe(true);
    // Paying clears the failure count; ops lifts the hold.
    await customer.post(`/api/billing/invoices/${inv!._id}/payments`, { method: "card", cardToken: "tok_visa" }, { "Idempotency-Key": key() });
    await flushJobs();
    expect((await byId(Customer, custId))!.failedPayments).toBe(0);
    expect((await ops.patch(`/api/customers/${custId}`, { creditHold: false })).status).toBe(200);
  });

  it("transient gateway errors are retried without charging twice", async () => {
    const companyId = customer.login!.body.user.companyId;
    const inv = await Invoice.findOne({ companyId, customerId: customer.login!.body.user.customerId, status: "issued", kind: "invoice" });
    const r = await customer.post(`/api/billing/invoices/${inv!._id}/payments`, { method: "card", cardToken: "tok_flaky" }, { "Idempotency-Key": key() });
    await flushJobs();
    const { Payment } = await import("../src/modules/billing/models");
    const p = await byId(Payment, r.body._id);
    expect(p!.status).toBe("succeeded");
    expect(p!.attempts).toBe(2);
    expect((await byId(Invoice, inv!._id))!.status).toBe("paid");
  });
});

describe("warehouse stock and scanning", () => {
  it("allocates on approval, ships on scanned pickup, releases on cancel, and refuses overselling", async () => {
    const companyId = customer.login!.body.user.companyId;
    const { Warehouse, WarehouseInventory } = await import("../src/modules/warehouse/models");
    const wh = await Warehouse.findOne({ companyId, code: "BER1" });
    const inv = await WarehouseInventory.findOne({ companyId, sku: "KH-RUG-160" });
    const before = { onHand: inv!.onHand, allocated: inv!.allocated };
    const item = [{ description: "Rug", sku: "KH-RUG-160", quantity: 2, weightKg: 9 }];
    const s = await book({ originWarehouseId: String(wh!._id), items: item });
    expect(s.pickup.city).toBe("Berlin");
    await act(ops, s._id, "approve");
    expect((await byId(WarehouseInventory, inv!._id))!.allocated).toBe(before.allocated + 2);
    await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: truckId });
    await act(driver, s._id, "accept");
    const scan = await warehouse.post("/api/warehouses/scan", { code: s.trackingCode, warehouseId: String(wh!._id) });
    expect(scan.body.options).toContain("pickup");
    const done = await warehouse.post("/api/warehouses/scan", { code: s.trackingCode, warehouseId: String(wh!._id), action: "pickup" });
    expect(done.body.shipment.status).toBe("picked_up");
    const after = await byId(WarehouseInventory, inv!._id);
    expect(after!.onHand).toBe(before.onHand - 2);
    expect(after!.allocated).toBe(before.allocated);

    const c = await book({ originWarehouseId: String(wh!._id), items: item });
    await act(ops, c._id, "approve");
    await act(customer, c._id, "cancel", { reason: "Changed my mind" });
    expect((await byId(WarehouseInventory, inv!._id))!.allocated).toBe(before.allocated);

    const tooMany = await customer.post("/api/shipments", booking({ originWarehouseId: String(wh!._id), items: [{ ...item[0], quantity: 5000 }] }), { "Idempotency-Key": key() });
    expect(tooMany.status).toBe(422);
    const barcode = await warehouse.post("/api/warehouses/scan", { code: inv!.barcode });
    expect(barcode.body.kind).toBe("inventory");
  });
});

describe("allocation rules", () => {
  it("blocks vehicles with expired documents, drivers without a valid licence, and overloads", async () => {
    const companyId = customer.login!.body.user.companyId;
    const s = await book();
    await act(ops, s._id, "approve");
    const oldVan = await Vehicle.findOne({ companyId, plate: "B-SL 1016" }); // inspection expired
    const r1 = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: jonasId, vehicleId: String(oldVan!._id) });
    expect(r1.status).toBe(422);
    expect(r1.body.error).toMatch(/inspection has expired/);
    const nina = await Driver.findOne({ companyId, name: "Nina Petrova" }); // licence expired
    const r2 = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: String(nina!._id), vehicleId: vanId });
    expect(r2.body.error).toMatch(/no valid driving licence/);
    const semi = await Vehicle.findOne({ companyId, plate: "B-SL 4401" });
    const r3 = await dispatch.post(`/api/shipments/${s._id}/assign`, { driverId: aylinId, vehicleId: String(semi!._id) }); // Aylin has B/C1 only
    expect(r3.body.error).toMatch(/doesn't cover class CE/);
    const heavy = await book({ items: [{ description: "Machine", quantity: 1, weightKg: 2000 }] });
    await act(ops, heavy._id, "approve");
    const r4 = await dispatch.post(`/api/shipments/${heavy._id}/assign`, { driverId: aylinId, vehicleId: vanId });
    expect(r4.body.error).toMatch(/over its 900 kg capacity/);
  });
});
