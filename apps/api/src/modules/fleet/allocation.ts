import { notFound, unprocessable } from "../../core/errors";
import { oid } from "../../infra/db";
import { Driver, DriverLicense, DriverShift, LICENSE_CLASSES } from "../drivers/models";
import { ACTIVE, Shipment } from "../shipments/models";
import { BLOCKING_DOCS, VEHICLE_TYPES, Vehicle, VehicleDocument } from "./models";

const covers = (held: string[], needed: string) => held.some((c) => LICENSE_CLASSES.indexOf(c as any) >= LICENSE_CLASSES.indexOf(needed as any));

/**
 * Checks before a driver and vehicle may take a load. Hard problems (expired licence or
 * documents, wrong licence class, vehicle in the workshop, over capacity) throw; soft ones
 * (no shift planned) come back as warnings for the dispatcher.
 */
export async function validateAllocation(companyId: string, driverId: string, vehicleId: string, addKg: number, opts: { at?: Date; excludeShipments?: string[] } = {}) {
  const at = opts.at ?? new Date();
  const [driver, vehicle] = await Promise.all([Driver.findOne({ companyId, _id: driverId }), Vehicle.findOne({ companyId, _id: vehicleId })]);
  if (!driver) throw notFound("Driver");
  if (!vehicle) throw notFound("Vehicle");
  const problems: string[] = [], warnings: string[] = [];

  if (driver.status !== "active") problems.push(`${driver.name} is ${driver.status.replace("_", " ")}`);
  const licences = await DriverLicense.find({ companyId, driverId, expiresAt: { $gt: at } });
  const needed = VEHICLE_TYPES[vehicle.type as keyof typeof VEHICLE_TYPES];
  if (!licences.length) problems.push(`${driver.name} has no valid driving licence on file`);
  else if (!covers(licences.flatMap((l) => l.classes as string[]), needed)) problems.push(`${driver.name}'s licence doesn't cover class ${needed} needed for a ${vehicle.type.replace("_", " ")}`);

  if (["maintenance", "out_of_service", "retired"].includes(vehicle.status)) problems.push(`${vehicle.plate} is ${vehicle.status.replace(/_/g, " ")}`);
  if (vehicle.status === "in_use" && vehicle.currentDriverId && String(vehicle.currentDriverId) !== driverId) problems.push(`${vehicle.plate} is in use by another driver`);
  const docs = await VehicleDocument.find({ companyId, vehicleId, type: { $in: BLOCKING_DOCS } });
  for (const type of BLOCKING_DOCS) {
    const valid = docs.some((d) => d.type === type && (!d.expiresAt || d.expiresAt > at));
    if (!valid) problems.push(`${vehicle.plate}: ${type} ${docs.some((d) => d.type === type) ? "has expired" : "is missing"}`);
  }

  const load = await Shipment.aggregate([
    { $match: { companyId: vehicle.companyId, vehicleId: vehicle._id, status: { $in: ["assigned", ...ACTIVE] }, ...(opts.excludeShipments?.length ? { _id: { $nin: opts.excludeShipments.map(oid) } } : {}) } },
    { $group: { _id: null, kg: { $sum: "$weightKg" } } },
  ]);
  const loadKg = (load[0]?.kg ?? 0) + addKg;
  if (loadKg > vehicle.capacityKg) problems.push(`${vehicle.plate} would carry ${Math.round(loadKg)} kg, over its ${vehicle.capacityKg} kg capacity`);

  const shift = await DriverShift.findOne({ companyId, driverId, start: { $lte: new Date(at.getTime() + 4 * 3600_000) }, end: { $gte: at }, status: { $in: ["planned", "active"] } });
  if (!shift) warnings.push(`${driver.name} has no shift planned around ${at.toISOString().slice(0, 16).replace("T", " ")}`);
  if (problems.length) throw unprocessable(problems.join("; "), "allocation_blocked");
  return { driver, vehicle, warnings, loadKg };
}

/** Availability board for dispatch: every vehicle with what blocks it, if anything. */
export async function vehicleAvailability(companyId: string) {
  const vehicles = await Vehicle.find({ companyId, status: { $ne: "retired" } }).sort({ plate: 1 });
  const docs = await VehicleDocument.find({ companyId, type: { $in: BLOCKING_DOCS } });
  const loads = await Shipment.aggregate([
    { $match: { companyId: oid(companyId), vehicleId: { $ne: null }, status: { $in: ["assigned", ...ACTIVE] } } },
    { $group: { _id: "$vehicleId", kg: { $sum: "$weightKg" }, count: { $sum: 1 } } },
  ]);
  const now = new Date();
  return vehicles.map((v) => {
    const blocks: string[] = [];
    for (const type of BLOCKING_DOCS) if (!docs.some((d) => String(d.vehicleId) === String(v._id) && d.type === type && (!d.expiresAt || d.expiresAt > now))) blocks.push(`${type} missing or expired`);
    if (["maintenance", "out_of_service"].includes(v.status)) blocks.push(v.status.replace(/_/g, " "));
    const l = loads.find((x) => String(x._id) === String(v._id));
    return { ...v.toJSON(), blocks, loadKg: l?.kg ?? 0, activeShipments: l?.count ?? 0, available: !blocks.length && (l?.kg ?? 0) < v.capacityKg };
  });
}
