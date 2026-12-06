import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { money } from "../core/http";
import { toPoint, type LatLng } from "../infra/db";
import { estimateLeg, haversineKm } from "../infra/maps";
import { logger } from "../infra/logger";
import { Counter, Expense, Invoice, Payment } from "../modules/billing/models";
import { Customer } from "../modules/customers/models";
import { Driver, DriverAssignment, DriverLicense, DriverShift } from "../modules/drivers/models";
import { FuelRecord, Vehicle, VehicleDocument, VehicleMaintenance } from "../modules/fleet/models";
import { Company, CompanyMember, User } from "../modules/identity/models";
import { ensureRoles } from "../modules/identity/setup";
import { Route, RouteStop } from "../modules/routing/models";
import { Shipment, ShipmentEvent, ShipmentItem, ShipmentTracking, type Status } from "../modules/shipments/models";
import { chargeableWeight, priceFor, type Tariff } from "../modules/shipments/pricing";
import { newTrackingCode } from "../modules/shipments/service";
import { Notification } from "../modules/system/models";
import { Geofence, GpsLocation } from "../modules/tracking/models";
import { circlePolygon } from "../modules/tracking/service";
import { StockMovement, Warehouse, WarehouseInventory } from "../modules/warehouse/models";

/**
 * Demo data. Swiftline Logistics (Berlin): 60 days of deliveries, invoices, payments, fuel and
 * maintenance, plus live work for today (pending approvals, a dispatch backlog, drivers on the
 * road, exceptions). Northbridge Freight (Hamburg) is a second tenant to show isolation.
 * All names and companies are fictional.
 */
export const DEMO_PASSWORD = "logitrack-demo";

let seed = 20261206;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const between = (a: number, b: number) => a + rnd() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const H = 3600_000, D = 24 * H;

const STREETS = ["Friedrichstraße", "Kantstraße", "Sonnenallee", "Prenzlauer Allee", "Schönhauser Allee", "Karl-Marx-Straße", "Hauptstraße", "Torstraße", "Greifswalder Straße", "Bergmannstraße", "Danziger Straße", "Müllerstraße", "Turmstraße", "Boxhagener Straße", "Warschauer Straße", "Kastanienallee", "Oranienstraße", "Invalidenstraße", "Landsberger Allee", "Frankfurter Allee", "Potsdamer Straße", "Hermannstraße", "Seestraße", "Brunnenstraße"];
const PLACES: { city: string; at: LatLng; spread: number; weight: number; pc: string }[] = [
  { city: "Berlin", at: { lat: 52.515, lng: 13.40 }, spread: 0.09, weight: 70, pc: "10" },
  { city: "Potsdam", at: { lat: 52.395, lng: 13.06 }, spread: 0.03, weight: 10, pc: "144" },
  { city: "Leipzig", at: { lat: 51.34, lng: 12.375 }, spread: 0.04, weight: 6, pc: "041" },
  { city: "Frankfurt (Oder)", at: { lat: 52.347, lng: 14.55 }, spread: 0.02, weight: 4, pc: "152" },
  { city: "Cottbus", at: { lat: 51.757, lng: 14.33 }, spread: 0.02, weight: 4, pc: "030" },
  { city: "Magdeburg", at: { lat: 52.13, lng: 11.63 }, spread: 0.03, weight: 6, pc: "391" },
];
const FIRST = ["Lena", "Jonas", "Mia", "Felix", "Hannah", "Paul", "Emma", "Ben", "Sofia", "Leon", "Clara", "Noah", "Ida", "Elias", "Marie", "Tim"];
const LAST = ["Becker", "Hoffmann", "Schulz", "Wagner", "Koch", "Richter", "Klein", "Wolf", "Neumann", "Schwarz", "Braun", "Krüger", "Hartmann", "Lange"];

function randomAddress(near?: LatLng) {
  let place = PLACES[0];
  if (!near) { let r = rnd() * 100; for (const p of PLACES) { if ((r -= p.weight) <= 0) { place = p; break; } } }
  const base = near ?? place.at, spread = near ? 0.01 : place.spread;
  const location = { lat: base.lat + between(-spread, spread) * 0.7, lng: base.lng + between(-spread, spread) };
  return { line1: `${pick(STREETS)} ${int(1, 180)}`, city: near ? "Berlin" : place.city, postcode: `${place.pc}${String(int(100, 999)).slice(0, 5 - place.pc.length)}`, country: "DE", location, contactName: `${pick(FIRST)} ${pick(LAST)}`, contactPhone: `+49 30 ${int(1000000, 9999999)}` };
}
const addr = (a: ReturnType<typeof randomAddress>) => ({ ...a, location: toPoint(a.location) });

export async function seedDemo() {
  const t0 = Date.now();
  logger.info("Seeding demo data…");
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const user = async (email: string, name: string, isSuperAdmin = false) => (await User.findOneAndUpdate({ email }, { $setOnInsert: { email, name, passwordHash: hash, isSuperAdmin } }, { upsert: true, new: true }))!;

  await user("platform@logitrack.dev", "Platform Admin", true);

  // ---------- Swiftline Logistics ----------
  const company = await Company.create({ name: "Swiftline Logistics", slug: "swiftline", plan: "enterprise" });
  const companyId = String(company._id);
  await ensureRoles(companyId);
  const tariff = company.tariff as unknown as Tariff;
  const c = { companyId };

  const people: Record<string, { email: string; name: string; role: string }> = {
    admin: { email: "admin@logitrack.dev", name: "Katrin Vogel", role: "company_admin" },
    ops: { email: "ops@logitrack.dev", name: "Daniel Roth", role: "ops_manager" },
    fleet: { email: "fleet@logitrack.dev", name: "Miriam Haas", role: "fleet_manager" },
    dispatch: { email: "dispatch@logitrack.dev", name: "Tobias Lindner", role: "dispatcher" },
    warehouse: { email: "warehouse@logitrack.dev", name: "Selin Aydin", role: "warehouse_staff" },
  };
  const staff: Record<string, { userId: string; name: string; role: string }> = {};
  for (const [k, p] of Object.entries(people)) {
    const u = await user(p.email, p.name);
    await CompanyMember.create({ ...c, userId: u._id, roleKey: p.role, lastSeenAt: new Date() });
    staff[k] = { userId: String(u._id), name: p.name, role: p.role };
  }

  // Warehouses + depot geofences
  const whDefs = [
    { code: "BER1", name: "Berlin Tempelhof Hub", at: { lat: 52.4675, lng: 13.3855 }, line1: "Ringbahnstraße 42", city: "Berlin", postcode: "12099", pallets: 2400 },
    { code: "BER2", name: "Berlin Marzahn Depot", at: { lat: 52.5412, lng: 13.5531 }, line1: "Wolfener Straße 32", city: "Berlin", postcode: "12681", pallets: 900 },
    { code: "LEJ1", name: "Leipzig Nord Crossdock", at: { lat: 51.3920, lng: 12.3900 }, line1: "Am Exer 10", city: "Leipzig", postcode: "04158", pallets: 1200 },
  ];
  const warehouses: any[] = [];
  for (const w of whDefs) {
    const doc = await Warehouse.create({ ...c, code: w.code, name: w.name, address: { line1: w.line1, city: w.city, postcode: w.postcode, country: "DE", location: toPoint(w.at), contactName: w.name }, location: toPoint(w.at), capacityPallets: w.pallets });
    await Geofence.create({ ...c, name: `${w.name} yard`, kind: "depot", area: circlePolygon(w.at, 350), center: toPoint(w.at), radiusM: 350, warehouseId: doc._id, alertOnEnter: false, alertOnExit: false });
    warehouses.push(doc);
  }
  const whAt = (w: (typeof warehouses)[number]) => ({ lat: w.location!.coordinates[1], lng: w.location!.coordinates[0] });
  await Geofence.create({ ...c, name: "Berlin low-emission zone (Umweltzone)", kind: "zone", area: { type: "Polygon", coordinates: [[[13.2866, 52.5466], [13.4277, 52.5596], [13.4917, 52.5303], [13.4824, 52.4790], [13.3926, 52.4600], [13.2989, 52.4881], [13.2866, 52.5466]]] }, alertOnEnter: false });
  await Geofence.create({ ...c, name: "Airport BER restricted apron", kind: "restricted", area: circlePolygon({ lat: 52.3667, lng: 13.5033 }, 1500), center: toPoint({ lat: 52.3667, lng: 13.5033 }), radiusM: 1500, alertOnEnter: true, alertOnExit: true });

  // Vehicles + documents
  const vDefs = [
    ["B-SL 1012", "van", "Mercedes-Benz", "Sprinter 316", 2022, 1200, 14, "diesel", 9.8],
    ["B-SL 1013", "van", "Ford", "Transit Custom", 2021, 1100, 10, "diesel", 8.9],
    ["B-SL 1014", "van", "Volkswagen", "Crafter 35", 2023, 1300, 16, "diesel", 10.2],
    ["B-SL 1015", "van", "Mercedes-Benz", "eSprinter", 2024, 900, 11, "electric", 26],
    ["B-SL 2201", "small_truck", "MAN", "TGL 8.190", 2020, 3500, 30, "diesel", 17.5],
    ["B-SL 2202", "small_truck", "Iveco", "Eurocargo 75E", 2019, 3200, 28, "diesel", 18.2],
    ["B-SL 3301", "truck", "Mercedes-Benz", "Atego 1224", 2021, 7500, 45, "diesel", 22.5],
    ["B-SL 3302", "truck", "DAF", "LF 260", 2018, 8000, 48, "diesel", 24.1],
    ["B-SL 4401", "semi", "Scania", "R 450", 2022, 24000, 90, "diesel", 29.5],
    ["B-SL 1016", "van", "Renault", "Master", 2017, 1250, 13, "diesel", 10.9],
  ] as const;
  const vehicles: any[] = [];
  const now = Date.now();
  for (const [i, v] of vDefs.entries()) {
    const home = warehouses[i % 4 === 3 ? 1 : 0];
    const doc = await Vehicle.create({ ...c, plate: v[0], type: v[1], make: v[2], model: v[3], year: v[4], capacityKg: v[5], capacityM3: v[6], fuelType: v[7], consumptionPer100: v[8], odometerKm: int(38_000, 210_000), homeWarehouseId: home._id, lastLocation: toPoint(whAt(home)), lastLocationAt: new Date(now - int(1, 20) * H) });
    vehicles.push(doc);
    for (const type of ["registration", "insurance", "inspection"] as const) {
      let expires = new Date(now + int(90, 500) * D);
      if (v[0] === "B-SL 1013" && type === "insurance") expires = new Date(now + 9 * D); // expiring soon
      if (v[0] === "B-SL 1016" && type === "inspection") expires = new Date(now - 12 * D); // expired: blocks dispatch
      await VehicleDocument.create({ ...c, vehicleId: doc._id, type, number: `${type.slice(0, 3).toUpperCase()}-${int(100000, 999999)}`, issuedAt: new Date(expires.getTime() - 365 * D), expiresAt: type === "registration" ? undefined : expires });
    }
  }
  // B-SL 2202 is in the workshop
  await Vehicle.updateOne({ ...c, _id: vehicles[5]._id }, { status: "maintenance" });
  await VehicleMaintenance.create({ ...c, vehicleId: vehicles[5]._id, kind: "repair", status: "in_progress", description: "Clutch replacement", startedAt: new Date(now - D), vendor: "MAN Truck & Bus Service Berlin", cost: 0 });

  // Drivers, licences, shifts
  const dDefs = [
    ["Jonas Weber", ["B", "C1", "C"], "driver@logitrack.dev"], ["Aylin Demir", ["B", "C1"], "driver2@logitrack.dev"], ["Marek Nowak", ["B", "C1", "C", "CE"], null],
    ["Sven Albrecht", ["B"], null], ["Fatima Haddad", ["B", "C1"], null], ["Lukas Brandt", ["B", "C1", "C"], null], ["Nina Petrova", ["B"], null], ["Ole Jansen", ["B", "C1", "C", "CE"], null],
  ] as const;
  const drivers: any[] = [];
  for (const [i, d] of dDefs.entries()) {
    const doc = await Driver.create({ ...c, name: d[0], phone: `+49 151 ${int(1000000, 9999999)}`, employeeNo: `D-${1001 + i}`, homeWarehouseId: warehouses[i % 4 === 3 ? 1 : 0]._id, hiredAt: new Date(now - int(200, 2000) * D), rating: Math.round(between(4.2, 5) * 10) / 10 });
    const expired = d[0] === "Nina Petrova";
    await DriverLicense.create({ ...c, driverId: doc._id, number: `B${int(1000000, 9999999)}X${int(10, 99)}`, classes: [...d[1]], issuedAt: new Date(now - 6 * 365 * D), expiresAt: new Date(now + (expired ? -20 : int(200, 3000)) * D), verified: true });
    if (d[2]) {
      const u = await user(d[2], d[0]);
      await CompanyMember.create({ ...c, userId: u._id, roleKey: "driver", driverId: doc._id });
      await Driver.updateOne({ ...c, _id: doc._id }, { userId: u._id, email: d[2] });
    }
    drivers.push(doc);
    for (let day = -14; day <= 7; day++) {
      if (day > 0 && (i + day) % 6 === 0) continue;
      const start = new Date(); start.setHours(6 + (i % 3), 0, 0, 0); start.setTime(start.getTime() + day * D);
      const end = new Date(start.getTime() + 9 * H);
      const past = end.getTime() < now, active = start.getTime() <= now && end.getTime() >= now;
      await DriverShift.create({ ...c, driverId: doc._id, start, end, status: past ? "completed" : active ? "active" : "planned", clockInAt: past || active ? new Date(start.getTime() + int(-5, 10) * 60_000) : undefined, clockOutAt: past ? new Date(end.getTime() + int(-10, 30) * 60_000) : undefined });
    }
  }
  const licenceOf = (i: number) => dDefs[i][1] as readonly string[];
  const NEED: Record<string, string> = { van: "B", small_truck: "C1", truck: "C", semi: "CE", bike: "AM" };
  const ORDER = ["AM", "B", "C1", "C", "CE"];
  const canDrive = (di: number, vi: number) => licenceOf(di).some((cl) => ORDER.indexOf(cl) >= ORDER.indexOf(NEED[vehicles[vi].type]));

  // Customers (+ portal user for Kranich Home)
  const cDefs = [
    ["Kranich Home GmbH", "KRANICH", "per_shipment", 0], ["Spreewald Feinkost AG", "SPREEWALD", "monthly", 5], ["Nordlicht Electronics", "NORDLICHT", "per_shipment", 0],
    ["Havelberg Pharma Logistik", "HAVELBERG", "monthly", 8], ["Urbanrad Bikes", "URBANRAD", "per_shipment", 0], ["Lindenhof Möbelwerk", "LINDENHOF", "per_shipment", 3],
    ["Kiezkaffee Rösterei", "KIEZKAFFEE", "per_shipment", 0], ["Brandenburg Bau & Werkzeug", "BBWERKZEUG", "monthly", 4],
  ] as const;
  const customers: any[] = [];
  for (const d of cDefs) {
    const pickup = randomAddress(PLACES[0].at);
    customers.push(await Customer.create({ ...c, name: d[0], code: d[1], email: `orders@${d[1].toLowerCase()}.example`, phone: `+49 30 ${int(1000000, 9999999)}`, vatId: `DE${int(100000000, 999999999)}`, billingMode: d[2], discountPct: d[3], paymentTermsDays: d[2] === "monthly" ? 30 : 14, creditLimit: d[2] === "monthly" ? 25000 : 5000, billingAddress: addr({ ...pickup, contactName: "Accounts payable" }), defaultPickup: addr(pickup) }));
  }
  const portalUser = await user("customer@logitrack.dev", "Sarah Kranich");
  await CompanyMember.create({ ...c, userId: portalUser._id, roleKey: "customer", customerId: customers[0]._id });

  // Warehouse stock (3PL) for Kranich Home and Nordlicht
  const skuDefs = [
    [0, "KH-LAMP-01", "4006381333931", "Floor lamp Arco, brass", 6.5, 140, "A-01-03"], [0, "KH-CHAIR-02", "4006381333948", "Dining chair oak (2-pack)", 14, 80, "A-02-01"], [0, "KH-RUG-160", "4006381333955", "Wool rug 160×230", 9, 45, "B-04-02"],
    [2, "NL-TV-55", "4012345678901", "55\" OLED TV", 24, 60, "C-01-01"], [2, "NL-SPK-02", "4012345678918", "Bluetooth speaker pair", 3.2, 300, "C-03-04"], [2, "NL-LAP-14", "4012345678925", "14\" laptop", 2.1, 150, "C-05-01"],
  ] as const;
  const inventory: any[] = [];
  for (const s of skuDefs) {
    const row = await WarehouseInventory.create({ ...c, warehouseId: warehouses[0]._id, customerId: customers[s[0]]._id, sku: s[1], barcode: s[2], description: s[3], unitWeightKg: s[4], onHand: s[5], reorderLevel: Math.round(s[5] * 0.15), bin: s[6] });
    inventory.push(row);
    await StockMovement.create({ ...c, warehouseId: row.warehouseId, inventoryId: row._id, sku: row.sku, type: "inbound", quantity: s[5], onHandAfter: s[5], allocatedAfter: 0, reference: `ASN-${int(10000, 99999)}`, by: { userId: staff.warehouse.userId, name: staff.warehouse.name }, at: new Date(now - 40 * D) });
  }

  // ---------- History: 60 days of shipments ----------
  const actor = (k: keyof typeof staff) => ({ userId: staff[k].userId, name: staff[k].name, role: staff[k].role });
  const driverActor = (di: number) => ({ userId: String(drivers[di].userId ?? drivers[di]._id), name: drivers[di].name, role: "driver" });
  const shipments: any[] = [], items: any[] = [], events: any[] = [], assignments: any[] = [], gps: any[] = [];
  const ev = (shipmentId: unknown, type: string, a: any, at: number, from: string | undefined, to: string, reason?: string, data?: any) => events.push({ ...c, shipmentId, type, actor: a, at: new Date(at), from, to, reason, data, published: true, createdAt: new Date(at) });

  function makeShipment(createdAt: number, ci: number, opts: { fromStock?: boolean; level?: "standard" | "express" | "same_day" } = {}): any {
    const cust = customers[ci];
    const _id = new mongoose.Types.ObjectId();
    const level = opts.level ?? (rnd() < 0.62 ? "standard" : rnd() < 0.75 ? "express" : "same_day");
    const fromStock = opts.fromStock ?? ((ci === 0 || ci === 2) && rnd() < 0.35);
    const pickup = fromStock ? { ...warehouses[0].address!.toObject(), location: whAt(warehouses[0]) } : { ...(cust.defaultPickup as any).toObject(), location: { lat: cust.defaultPickup!.location!.coordinates![1], lng: cust.defaultPickup!.location!.coordinates![0] } };
    const dropoff = randomAddress();
    const its = fromStock
      ? (() => { const inv = pick(inventory.filter((x) => String(x.customerId) === String(cust._id))); return [{ description: inv.description!, sku: inv.sku, inventoryId: inv._id, quantity: int(1, 3), weightKg: inv.unitWeightKg }]; })()
      : Array.from({ length: int(1, 3) }, () => ({ description: pick(["Carton", "Pallet", "Parcel", "Crate", "Roll cage"]), quantity: int(1, 4), weightKg: Math.round(between(2, 60) * 10) / 10, lengthCm: int(30, 120), widthCm: int(20, 80), heightCm: int(15, 90) }));
    const w = chargeableWeight(its as any, tariff.volumetricDivisor);
    const leg = estimateLeg(pickup.location, dropoff.location);
    const price = priceFor(tariff, leg.distanceKm, w.chargeableKg, level, cust.discountPct);
    const promisedBy = createdAt + tariff.serviceHours[level] * H;
    for (const i of its) items.push({ ...c, shipmentId: _id, ...i });
    return { _id, ...c, trackingCode: newTrackingCode(), reference: rnd() < 0.6 ? `PO-${int(10000, 99999)}` : undefined, customerId: cust._id, createdBy: { userId: staff.ops.userId, name: cust.name }, serviceLevel: level, status: "requested" as Status, pickup: addr(pickup), dropoff: addr(dropoff), originWarehouseId: fromStock ? warehouses[0]._id : undefined, weightKg: w.actualKg, volumeM3: w.volumeM3, packages: its.reduce((n, i) => n + i.quantity, 0), distanceKm: leg.distanceKm, durationMin: leg.durationMin, price, promisedBy: new Date(promisedBy), createdAt: new Date(createdAt), updatedAt: new Date(createdAt), attempts: 0, delayed: false, invoiced: false, _pickup: pickup.location, _dropoff: dropoff.location };
  }

  function eligiblePair(load: number): [number, number] {
    for (let k = 0; k < 50; k++) {
      const vi = int(0, vehicles.length - 1), di = int(0, drivers.length - 2); // Nina (expired licence) gets no work
      if (vi === 5 || vi === 9) continue;
      if (vehicles[vi].capacityKg >= load && canDrive(di, vi)) return [di, vi];
    }
    return [0, 0];
  }

  /** Walks a shipment through the workflow up to `until`, writing coherent events. */
  function progress(s: any, until: Status | "full", outcome: "delivered" | "returned" | "lost" | "damaged" | "cancelled" | "rejected", cutoff: number) {
    let t = s.createdAt.getTime();
    const step = (min: number, max: number) => (t += between(min, max) * 60_000);
    const stop = (st: Status) => until === st || t > cutoff;
    ev(s._id, "status", { name: s.createdBy.name, role: "customer", userId: String(portalUser._id) }, t, undefined, "requested", "Booked", { action: "book", price: s.price.total });
    if (outcome === "rejected") { step(20, 180); ev(s._id, "status", actor("ops"), t, "requested", "rejected", pick(["Address outside our service area", "Dangerous goods not declared", "Duplicate booking"])); s.status = "rejected"; return; }
    if (until === "requested") return;
    step(15, 150); ev(s._id, "status", actor("ops"), t, "requested", "approved", undefined, { action: "approve" }); s.status = "approved";
    if (outcome === "cancelled") { step(30, 600); ev(s._id, "status", { name: s.createdBy.name, role: "customer", userId: String(portalUser._id) }, t, "approved", "cancelled", pick(["Order cancelled by end customer", "Booked twice by mistake", "Goods not ready"])); s.status = "cancelled"; return; }
    if (stop("approved")) return;
    const [di, vi] = eligiblePair(s.weightKg);
    s.driverId = drivers[di]._id; s.vehicleId = vehicles[vi]._id; s._di = di;
    const asg = { _id: new mongoose.Types.ObjectId(), ...c, driverId: s.driverId, vehicleId: s.vehicleId, shipmentId: s._id, status: "offered", assignedBy: staff.dispatch.name, createdAt: new Date(t) };
    assignments.push(asg); s.assignmentId = asg._id;
    step(20, 240); ev(s._id, "status", actor("dispatch"), t, "approved", "assigned", "Driver and vehicle assigned", { action: "assign", driverId: String(s.driverId), vehicleId: String(s.vehicleId) }); s.status = "assigned";
    if (stop("assigned")) return;
    step(2, 40); ev(s._id, "status", driverActor(di), t, "assigned", "accepted", undefined, { action: "accept" }); s.status = "accepted"; asg.status = "accepted";
    if (stop("accepted")) return;
    // collected next working morning for standard, within hours for express/same day
    if (s.serviceLevel === "standard") { const d = new Date(t + D); d.setHours(int(7, 11), int(0, 59)); t = Math.max(t + 30 * 60_000, d.getTime()); } else step(30, 120);
    ev(s._id, "status", s.originWarehouseId ? actor("warehouse") : driverActor(di), t, "accepted", "picked_up", s.originWarehouseId ? "Handed to driver at the warehouse (scanned)" : undefined, { action: "pickup" }); s.status = "picked_up"; s.pickedUpAt = new Date(t);
    if (stop("picked_up")) return;
    step(5, 20); ev(s._id, "status", driverActor(di), t, "picked_up", "in_transit", undefined, { action: "depart" }); s.status = "in_transit";
    if (outcome === "lost") { step(200, 2000); ev(s._id, "exception", actor("ops"), t, "in_transit", "lost", "Parcel not found at crossdock after scan gap", { action: "lost" }); s.status = "lost"; s.exception = { type: "lost", reason: "Parcel not found at crossdock after scan gap", at: new Date(t) }; asg.status = "cancelled"; return; }
    if (stop("in_transit")) return;
    step(s.durationMin * 0.6, s.durationMin * 1.3 + 30); ev(s._id, "status", driverActor(di), t, "in_transit", "out_for_delivery", undefined, { action: "out_for_delivery" }); s.status = "out_for_delivery";
    if (stop("out_for_delivery")) return;
    const fails = outcome === "returned" ? 3 : rnd() < 0.08 ? 1 : 0;
    for (let a = 1; a <= fails; a++) {
      step(5, 30);
      const why = pick(["Recipient not at home", "Business closed", "Access code didn't work", "Recipient refused delivery"]);
      ev(s._id, "exception", driverActor(di), t, "out_for_delivery", "failed_attempt", why, { action: "fail_attempt", attempt: a }); s.status = "failed_attempt"; s.attempts = a;
      if (a === 3) { ev(s._id, "exception", { userId: "000000000000000000000000", name: "System", role: "system" }, t, "failed_attempt", "returning", "Delivery failed 3 times", { action: "return" }); s.status = "returning"; s.exception = { type: "return_to_sender", reason: "Delivery failed 3 times", at: new Date(t) }; break; }
      step(600, 1400); ev(s._id, "status", actor("dispatch"), t, "failed_attempt", "in_transit", "Rescheduled for next day", { action: "reschedule" });
      step(20, 60); ev(s._id, "status", driverActor(di), t, "in_transit", "out_for_delivery", undefined, { action: "out_for_delivery" }); s.status = "out_for_delivery";
    }
    if (outcome === "returned") { step(600, 2000); ev(s._id, "status", actor("warehouse"), t, "returning", "returned", "Returned goods received (scanned)", { action: "returned" }); s.status = "returned"; s.deliveredAt = new Date(t); asg.status = "completed"; return; }
    if (outcome === "damaged") { step(5, 20); ev(s._id, "exception", driverActor(di), t, "out_for_delivery", "damaged", "Pallet crushed, goods unusable", { action: "damaged", severity: "total" }); s.status = "damaged"; s.damage = { severity: "total", description: "Pallet crushed, goods unusable", reportedAt: new Date(t) }; s.exception = { type: "damaged", reason: "Pallet crushed, goods unusable", at: new Date(t) }; asg.status = "cancelled"; return; }
    step(4, 25);
    const far = rnd() < 0.03, podAt = far ? { lat: s._dropoff.lat + 0.006, lng: s._dropoff.lng + 0.004 } : { lat: s._dropoff.lat + between(-0.0004, 0.0004), lng: s._dropoff.lng + between(-0.0004, 0.0004) };
    const dist = Math.round(haversineKm(podAt, s._dropoff) * 1000);
    s.pod = { recipientName: `${pick(FIRST)} ${pick(LAST)}`, at: new Date(t), location: toPoint(podAt), distanceFromDropoffM: dist, flagged: dist > 250 };
    ev(s._id, "status", driverActor(di), t, "out_for_delivery", "delivered", far ? `Delivered ${dist} m from the address (flagged)` : undefined, { action: "deliver", recipient: s.pod.recipientName, podDistanceM: dist }, ); s.status = "delivered"; s.deliveredAt = new Date(t);
    s.delayed = t > s.promisedBy.getTime(); asg.status = "completed";
    // A thin GPS trace for recent deliveries (route history)
    if (now - t < 4 * D) for (let k = 0; k <= 12; k++) {
      const f = k / 12, at = s.pickedUpAt.getTime() + (t - s.pickedUpAt.getTime()) * f;
      gps.push({ ...c, driverId: s.driverId, vehicleId: s.vehicleId, shipmentIds: [s._id], location: toPoint({ lat: s._pickup.lat + (s._dropoff.lat - s._pickup.lat) * f + between(-0.002, 0.002), lng: s._pickup.lng + (s._dropoff.lng - s._pickup.lng) * f + between(-0.002, 0.002) }), speedKmh: int(20, 70), recordedAt: new Date(at), receivedAt: new Date(at), source: "device" });
    }
  }

  for (let day = 60; day >= 1; day--) {
    const n = int(3, 8) + (day % 7 === 0 || day % 7 === 6 ? -2 : 0);
    for (let k = 0; k < n; k++) {
      const created = now - day * D + int(7, 17) * H + int(0, 59) * 60_000;
      const ci = rnd() < 0.3 ? 0 : int(0, customers.length - 1);
      const s = makeShipment(created, ci);
      const r = rnd();
      const outcome = r < 0.86 ? "delivered" : r < 0.9 ? "returned" : r < 0.92 ? "damaged" : r < 0.93 ? "lost" : r < 0.97 ? "cancelled" : "rejected";
      progress(s, "full", outcome, now - 2 * H);
      shipments.push(s);
    }
  }

  // ---------- Today: live work ----------
  const today = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return Math.min(d.getTime(), now - 5 * 60_000); };
  const live: any[] = [];
  const addLive = (s: any) => { shipments.push(s); live.push(s); return s; };
  // Waiting for approval
  for (let k = 0; k < 5; k++) { const s = makeShipment(now - int(10, 180) * 60_000, k === 0 ? 0 : int(1, 7)); progress(s, "requested", "delivered", now); addLive(s); }
  // Approved, waiting for dispatch (some from warehouse stock)
  for (let k = 0; k < 7; k++) { const s = makeShipment(now - int(2, 20) * H, k < 2 ? 0 : int(1, 7), { fromStock: k < 2 }); progress(s, "approved", "delivered", now); addLive(s); }
  // On the road: Jonas (driver@) has a planned route; others are mid-delivery
  const onRoad: { di: number; vi: number; statuses: Status[] }[] = [
    { di: 0, vi: 6, statuses: ["out_for_delivery", "in_transit", "picked_up", "accepted"] },
    { di: 1, vi: 0, statuses: ["in_transit", "accepted", "assigned"] },
    { di: 2, vi: 8, statuses: ["in_transit"] },
    { di: 3, vi: 1, statuses: ["out_for_delivery", "failed_attempt"] },
    { di: 4, vi: 2, statuses: ["picked_up", "in_transit"] },
    { di: 5, vi: 4, statuses: ["on_hold"] },
  ];
  const routeFor: Record<number, any[]> = {};
  for (const r of onRoad) {
    routeFor[r.di] = [];
    for (const [k, st] of r.statuses.entries()) {
      const s = makeShipment(today(7, int(0, 50)) - int(1, 20) * H, r.di === 0 && k === 1 ? 0 : int(0, 7), { level: k === 0 && r.di === 3 ? "same_day" : undefined });
      // Today's deliveries stay in the Berlin area so the live map is readable.
      const d = randomAddress(PLACES[0].at); s.dropoff = addr(d); s._dropoff = d.location;
      const leg = estimateLeg(s._pickup, d.location); s.distanceKm = leg.distanceKm; s.durationMin = leg.durationMin; s.price = priceFor(tariff, leg.distanceKm, s.price.chargeableKg, s.serviceLevel, customers.find((x) => String(x._id) === String(s.customerId))!.discountPct);
      const target: Status = st === "failed_attempt" || st === "on_hold" ? "out_for_delivery" : st;
      progress(s, target, "delivered", now);
      s.driverId = drivers[r.di]._id; s.vehicleId = vehicles[r.vi]._id; s._di = r.di;
      const asg = assignments.find((a) => String(a._id) === String(s.assignmentId)); if (asg) { asg.driverId = s.driverId; asg.vehicleId = s.vehicleId; }
      for (const e of events) if (String(e.shipmentId) === String(s._id) && e.actor?.role === "driver") e.actor = driverActor(r.di);
      let t = events.filter((e) => String(e.shipmentId) === String(s._id)).reduce((m, e) => Math.max(m, e.at.getTime()), 0);
      if (st === "failed_attempt") { t += 10 * 60_000; ev(s._id, "exception", driverActor(r.di), t, "out_for_delivery", "failed_attempt", "Recipient not at home", { action: "fail_attempt", attempt: 1 }); s.status = "failed_attempt"; s.attempts = 1; s.exception = { type: "delivery_failed", reason: "Recipient not at home", at: new Date(t) }; }
      if (st === "on_hold") { t += 10 * 60_000; ev(s._id, "exception", driverActor(r.di), t, "out_for_delivery", "on_hold", "Recipient asked to deliver tomorrow morning; warehouse closed", { action: "hold" }); s.status = "on_hold"; s.exception = { type: "on_hold", reason: "Recipient asked to deliver tomorrow morning; warehouse closed", at: new Date(t) }; }
      if (r.di === 2) { s.promisedBy = new Date(now - 40 * 60_000); s.delayed = true; s.delayMinutes = 40; ev(s._id, "delay", { userId: "000000000000000000000000", name: "System", role: "system" }, now - 35 * 60_000, s.status, s.status, "Not delivered by the promised time", { delayMinutes: 40 }); }
      addLive(s); routeFor[r.di].push(s);
    }
  }

  // Invoices + payments for history
  const custById = new Map(customers.map((x) => [String(x._id), x]));
  const invoices: any[] = [], payments: any[] = [];
  let seq = 0;
  const year = new Date().getFullYear();
  const mkInvoice = (custId: unknown, lines: any[], issuedAt: number, period?: any) => {
    const cust = custById.get(String(custId))!;
    const subtotal = money(lines.reduce((s, l) => s + l.amount, 0)), tax = money(subtotal * tariff.taxRate);
    const inv = { _id: new mongoose.Types.ObjectId(), ...c, number: `INV-${year}-${String(++seq).padStart(6, "0")}`, customerId: custId, kind: "invoice", lines, currency: "EUR", subtotal, taxRate: tariff.taxRate, tax, total: money(subtotal + tax), amountPaid: 0, credited: 0, status: "issued", issuedAt: new Date(issuedAt), dueAt: new Date(issuedAt + cust.paymentTermsDays * D), period, createdAt: new Date(issuedAt), updatedAt: new Date(issuedAt), reminderCount: 0 };
    invoices.push(inv); return inv;
  };
  const line = (s: any) => ({ shipmentId: s._id, description: `${s.trackingCode} · ${s.serviceLevel.replace("_", " ")} · ${s.pickup.city} → ${s.dropoff.city} · ${s.distanceKm} km, ${s.price.chargeableKg} kg${s.status === "returned" ? " (returned to sender)" : ""}`, quantity: 1, unitPrice: s.price.net, amount: s.price.net });
  const billable = shipments.filter((s) => ["delivered", "returned"].includes(s.status) && s.deliveredAt);
  for (const s of billable) {
    if (custById.get(String(s.customerId))!.billingMode !== "per_shipment") continue;
    const inv = mkInvoice(s.customerId, [line(s)], s.deliveredAt.getTime() + 15 * 60_000);
    s.invoiced = true; s.invoiceId = inv._id;
    ev(s._id, "payment", { userId: "000000000000000000000000", name: "System", role: "system" }, inv.issuedAt.getTime(), undefined, undefined as any, `Invoice ${inv.number} issued`, { action: "invoiced", invoiceId: String(inv._id) });
  }
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  for (const cust of customers.filter((x) => x.billingMode === "monthly")) {
    const groups = new Map<string, any[]>();
    for (const s of billable.filter((s) => String(s.customerId) === String(cust._id) && s.deliveredAt < monthStart)) {
      const key = `${s.deliveredAt.getFullYear()}-${s.deliveredAt.getMonth()}`;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    for (const [key, list] of groups) {
      const [y, m] = key.split("-").map(Number);
      const end = new Date(y, m + 1, 1).getTime();
      const inv = mkInvoice(cust._id, list.map(line), end + 6 * H, { from: new Date(y, m, 1), to: new Date(end) });
      for (const s of list) { s.invoiced = true; s.invoiceId = inv._id; }
    }
  }
  for (const inv of invoices) {
    const age = (now - inv.issuedAt.getTime()) / D;
    const r = rnd();
    if (age > 3 && r < Math.min(0.92, age / 20)) {
      const at = Math.min(now - H, inv.issuedAt.getTime() + between(1, Math.min(age, 25)) * D);
      const partial = rnd() < 0.05;
      const amount = partial ? money(inv.total * 0.5) : inv.total;
      const method = rnd() < 0.6 ? "card" : "bank_transfer";
      payments.push({ ...c, invoiceId: inv._id, customerId: inv.customerId, amount, method, status: "succeeded", gatewayRef: method === "card" ? `ch_${int(1e8, 9e8).toString(36)}` : undefined, reference: method === "bank_transfer" ? `SEPA ${inv.number}` : undefined, idempotencyKey: `seed-${inv.number}`, processedAt: new Date(at), createdAt: new Date(at), updatedAt: new Date(at), attempts: 1, recordedBy: { userId: staff.admin.userId, name: method === "card" ? "Customer portal" : staff.admin.name } });
      inv.amountPaid = amount; inv.status = partial ? "partially_paid" : "paid"; if (!partial) inv.paidAt = new Date(at);
    } else if (age > 20 && rnd() < 0.3) inv.reminderCount = 1;
  }
  // One declined card payment on an open Kranich invoice
  const openKranich = invoices.find((i) => String(i.customerId) === String(customers[0]._id) && i.status === "issued");
  if (openKranich) {
    payments.push({ ...c, invoiceId: openKranich._id, customerId: openKranich.customerId, amount: openKranich.total, method: "card", status: "failed", cardToken: "tok_declined", failureCode: "card_declined", failureMessage: "The card was declined", idempotencyKey: `seed-failed-${openKranich.number}`, processedAt: new Date(now - 2 * D), createdAt: new Date(now - 2 * D), updatedAt: new Date(now - 2 * D), attempts: 1 });
    openKranich.lastPaymentFailedAt = new Date(now - 2 * D);
    await Customer.updateOne({ ...c, _id: customers[0]._id }, { failedPayments: 1 });
  }
  // Credit notes for invoiced shipments that were later lost/damaged: none in history (they fail before delivery).

  // Stock allocation for today's warehouse shipments not yet collected; consumption for collected ones.
  for (const s of shipments.filter((s) => s.originWarehouseId)) {
    const its = items.filter((i) => String(i.shipmentId) === String(s._id) && i.inventoryId);
    for (const i of its) {
      const collected = !["requested", "rejected", "cancelled", "approved", "assigned", "accepted"].includes(s.status) || s.pickedUpAt;
      const reserved = ["approved", "assigned", "accepted"].includes(s.status);
      if (collected) {
        const row = await WarehouseInventory.findOneAndUpdate({ ...c, _id: i.inventoryId }, { $inc: { onHand: -i.quantity } }, { new: true });
        await StockMovement.create({ ...c, warehouseId: row!.warehouseId, inventoryId: row!._id, sku: row!.sku, type: "outbound", quantity: -i.quantity, onHandAfter: row!.onHand, allocatedAfter: row!.allocated, shipmentId: s._id, scannedCode: s.trackingCode, by: { userId: staff.warehouse.userId, name: staff.warehouse.name }, at: s.pickedUpAt ?? s.createdAt });
        if (s.status === "returned") {
          const back = await WarehouseInventory.findOneAndUpdate({ ...c, _id: i.inventoryId }, { $inc: { onHand: i.quantity } }, { new: true });
          await StockMovement.create({ ...c, warehouseId: back!.warehouseId, inventoryId: back!._id, sku: back!.sku, type: "return", quantity: i.quantity, onHandAfter: back!.onHand, allocatedAfter: back!.allocated, shipmentId: s._id, reason: "Returned to sender", by: { userId: staff.warehouse.userId, name: staff.warehouse.name }, at: s.deliveredAt });
        }
      } else if (reserved) {
        const row = await WarehouseInventory.findOneAndUpdate({ ...c, _id: i.inventoryId }, { $inc: { allocated: i.quantity } }, { new: true });
        await StockMovement.create({ ...c, warehouseId: row!.warehouseId, inventoryId: row!._id, sku: row!.sku, type: "allocate", quantity: 0, onHandAfter: row!.onHand, allocatedAfter: row!.allocated, shipmentId: s._id, reason: `Allocated ${i.quantity}`, by: { userId: staff.ops.userId, name: staff.ops.name }, at: s.createdAt });
      }
    }
  }

  // Persist shipments (strip helper fields)
  for (const s of shipments) { delete s._pickup; delete s._dropoff; delete s._di; }
  await Shipment.insertMany(shipments);
  await ShipmentItem.insertMany(items);
  await ShipmentEvent.insertMany(events.filter((e) => e.to !== undefined || e.type === "payment").map((e) => (e.to === undefined ? { ...e, to: undefined } : e)));
  await DriverAssignment.insertMany(assignments);
  await Invoice.insertMany(invoices);
  await Payment.insertMany(payments);
  await Counter.create({ ...c, name: `INV-${year}`, seq });
  if (gps.length) await GpsLocation.insertMany(gps);

  // Live tracking state + vehicle positions for drivers on the road
  for (const r of onRoad) {
    const list = routeFor[r.di];
    const v = vehicles[r.vi];
    const lead = list[0];
    const p = lead.pickup.location.coordinates, d = lead.dropoff.location.coordinates;
    const f = lead.status === "out_for_delivery" ? 0.85 : lead.status === "in_transit" ? 0.45 : lead.status === "on_hold" ? 0.7 : 0.05;
    const at = { lat: p[1] + (d[1] - p[1]) * f, lng: p[0] + (d[0] - p[0]) * f };
    await Vehicle.updateOne({ ...c, _id: v._id }, { status: "in_use", currentDriverId: drivers[r.di]._id, lastLocation: toPoint(at), lastLocationAt: new Date(now - 60_000) });
    for (const s of list) {
      if (["assigned"].includes(s.status)) continue;
      const tgt = s.status === "accepted" ? s.pickup.location.coordinates : s.dropoff.location.coordinates;
      const km = haversineKm(at, { lat: tgt[1], lng: tgt[0] }) * 1.25;
      await ShipmentTracking.create({ ...c, shipmentId: s._id, driverId: s.driverId, vehicleId: s.vehicleId, active: true, location: toPoint(at), speedKmh: 35, updatedAt: new Date(now - 60_000), distanceRemainingKm: Math.round(km * 10) / 10, eta: new Date(now + (km / 42) * H), startedAt: new Date(now - 3 * H), traveledKm: Math.round(between(5, 40)) });
      await Shipment.updateOne({ ...c, _id: s._id }, { eta: new Date(now + (km / 42) * H) });
    }
  }

  // Jonas's planned route for today (the driver app shows stops in this order)
  const jonas = routeFor[0];
  const route = await Route.create({ ...c, name: "Berlin south loop", date: new Date(), driverId: drivers[0]._id, vehicleId: vehicles[6]._id, startWarehouseId: warehouses[0]._id, startLocation: warehouses[0].location, departAt: new Date(today(7, 30)), status: "in_progress", shipmentIds: jonas.map((s) => s._id), algorithm: "nearest-neighbour + 2-opt/or-opt (pickup before delivery)", distanceSource: "estimate", createdBy: { userId: staff.dispatch.userId, name: staff.dispatch.name } });
  let seqNo = 0, clock = route.departAt.getTime(), total = 0, prev = whAt(warehouses[0]);
  for (const s of [...jonas].reverse()) {
    const stops: [string, any][] = s.status === "accepted" ? [["pickup", s.pickup], ["delivery", s.dropoff]] : [["delivery", s.dropoff]];
    for (const [kind, a] of stops) {
      const at = { lat: a.location.coordinates[1], lng: a.location.coordinates[0] };
      const leg = estimateLeg(prev, at); clock += leg.durationMin * 60_000; total += leg.distanceKm;
      await RouteStop.create({ ...c, routeId: route._id, sequence: ++seqNo, kind, shipmentId: s._id, location: a.location, address: `${a.line1}, ${a.city}`, plannedArrival: new Date(clock), legKm: leg.distanceKm, legMin: leg.durationMin, status: kind === "delivery" && s.status === "delivered" ? "completed" : "pending" });
      clock += 8 * 60_000; prev = at;
    }
  }
  await Route.updateOne({ ...c, _id: route._id }, { totalKm: money(total), totalMin: Math.round((clock - route.departAt.getTime()) / 60_000), fuelLiters: money((total * vehicles[6].consumptionPer100) / 100), fuelCost: money(((total * vehicles[6].consumptionPer100) / 100) * 1.72), naiveKm: money(total * 1.18) });
  await Shipment.updateMany({ ...c, _id: { $in: jonas.map((s) => s._id) } }, { routeId: route._id });

  // Fuel records (weekly per vehicle, with odometer progression) and maintenance history
  const fuel: any[] = [];
  for (const v of vehicles) {
    let odo = v.odometerKm - 60 * int(90, 220);
    for (let day = 60; day >= 1; day -= int(5, 9)) {
      const km = int(500, 1400);
      odo += km;
      const liters = v.fuelType === "electric" ? 0 : money((km * v.consumptionPer100 * between(0.92, 1.12)) / 100);
      if (!liters) continue;
      const ppl = money(between(1.62, 1.84));
      fuel.push({ ...c, vehicleId: v._id, driverId: pick(drivers)._id, at: new Date(now - day * D + int(6, 18) * H), liters, pricePerLiter: ppl, total: money(liters * ppl), odometerKm: odo, station: pick(["Aral Tempelhofer Damm", "Shell A10 Michendorf", "TotalEnergies Marzahn", "Jet Schöneberg", "Esso Adlershof"]), fullTank: true });
    }
    await Vehicle.updateOne({ ...c, _id: v._id }, { odometerKm: Math.max(v.odometerKm, odo) });
  }
  await FuelRecord.insertMany(fuel);
  for (const [i, v] of vehicles.entries()) {
    await VehicleMaintenance.create({ ...c, vehicleId: v._id, kind: "service", status: "completed", description: "Scheduled service: oil, filters, brakes check", startedAt: new Date(now - int(20, 50) * D), completedAt: new Date(now - int(10, 19) * D), cost: money(between(280, 1450)), vendor: pick(["Fleet Service Berlin", "Autohaus Neukölln", "Truck Center Schönefeld"]) });
    if (i % 3 === 0) await VehicleMaintenance.create({ ...c, vehicleId: v._id, kind: pick(["inspection", "tyres", "service"]), status: "scheduled", description: "Next periodic check", dueDate: new Date(now + int(-3, 25) * D), dueOdometerKm: v.odometerKm + int(-500, 3000), vendor: "Fleet Service Berlin" });
  }
  await VehicleMaintenance.create({ ...c, vehicleId: vehicles[7]._id, kind: "breakdown", status: "completed", description: "Alternator failure on A100, towed to workshop", reportedBy: drivers[5].name, startedAt: new Date(now - 18 * D), completedAt: new Date(now - 16 * D), cost: 860 });

  // Driver expenses
  const exp: any[] = [];
  for (let k = 0; k < 40; k++) {
    const di = int(0, 6), at = now - int(1, 55) * D;
    const status = at < now - 10 * D ? pick(["approved", "reimbursed", "reimbursed", "rejected"]) : pick(["submitted", "submitted", "approved"]);
    exp.push({ ...c, driverId: drivers[di]._id, category: pick(["toll", "parking", "parking", "meals", "fuel", "other"]), amount: money(between(4, 85)), description: pick(["Parking at customer site", "Lunch on long route", "Toll Poland transit", "Emergency fuel top-up", "Car wash before inspection"]), incurredAt: new Date(at), status, submittedBy: { userId: String(drivers[di].userId ?? drivers[di]._id), name: drivers[di].name }, decidedBy: status !== "submitted" ? { userId: staff.fleet.userId, name: staff.fleet.name } : undefined, decidedAt: status !== "submitted" ? new Date(at + 2 * D) : undefined, decisionNote: status === "rejected" ? "No receipt attached" : undefined });
  }
  await Expense.insertMany(exp);

  await Notification.insertMany([
    { ...c, userId: staff.dispatch.userId, type: "shipment.delayed", title: `${routeFor[2][0].trackingCode} delayed`, body: "Not delivered by the promised time", link: `/shipments/${routeFor[2][0]._id}`, severity: "warning" },
    { ...c, userId: staff.ops.userId, type: "shipment.requested", title: `${live[0].trackingCode}: new booking`, body: "Waiting for approval", link: `/shipments/${live[0]._id}` },
    { ...c, userId: staff.fleet.userId, type: "document.expiring", title: "B-SL 1013 insurance expires in 9 days", link: "/fleet", severity: "warning" },
  ]);

  // ---------- Second tenant ----------
  const nb = await Company.create({ name: "Northbridge Freight", slug: "northbridge", plan: "growth" });
  await ensureRoles(String(nb._id));
  const nbAdmin = await user("admin@northbridge.dev", "Henrik Paulsen");
  await CompanyMember.create({ companyId: nb._id, userId: nbAdmin._id, roleKey: "company_admin" });
  const nbHub = { lat: 53.5370, lng: 9.9690 };
  await Warehouse.create({ companyId: nb._id, code: "HAM1", name: "Hamburg Waltershof", address: { line1: "Köhlbranddeich 20", city: "Hamburg", postcode: "21129", country: "DE", location: toPoint(nbHub) }, location: toPoint(nbHub) });
  const nbCust = await Customer.create({ companyId: nb._id, name: "Elbe Outdoor GmbH", code: "ELBE", billingMode: "per_shipment" });
  for (let k = 0; k < 6; k++) {
    const d = { lat: nbHub.lat + between(-0.06, 0.06), lng: nbHub.lng + between(-0.1, 0.1) };
    await Shipment.create({ companyId: nb._id, trackingCode: newTrackingCode(), customerId: nbCust._id, status: "requested", pickup: { line1: "Köhlbranddeich 20", city: "Hamburg", country: "DE", location: toPoint(nbHub) }, dropoff: { line1: `${pick(STREETS)} ${int(1, 99)}`, city: "Hamburg", country: "DE", location: toPoint(d) }, weightKg: 12, price: priceFor(tariff, 12, 12, "standard"), promisedBy: new Date(now + 3 * D) });
  }

  logger.info({ shipments: shipments.length, events: events.length, invoices: invoices.length, payments: payments.length, ms: Date.now() - t0 }, "Demo data ready");
}
