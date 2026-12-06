import { useState } from "react";
import { api, useAction, useApi } from "@/lib/api";
import { label } from "@/lib/format";
import { ErrorNote, Field, Modal } from "./ui";

/** Driver + vehicle picker that shows why a choice is blocked before the server refuses it. */
export function useFleetChoices(open: boolean) {
  const drivers = useApi<{ drivers: any[] }>(open ? "/api/drivers" : null).data?.drivers ?? [];
  const vehicles = useApi<{ vehicles: any[] }>(open ? "/api/fleet/vehicles" : null).data?.vehicles ?? [];
  return { drivers, vehicles };
}

export function driverNote(d: any) {
  if (d.status !== "active") return label(d.status);
  if (!d.licenceValid) return "licence expired";
  return `${d.licenceClasses.join("/")}${d.onShift ? " · on shift" : d.shift ? " · shift later" : " · no shift"}${d.activeShipments ? ` · ${d.activeShipments} active` : ""}`;
}
export function vehicleNote(v: any) {
  if (v.blocks.length) return v.blocks.join(", ");
  return `${label(v.type)} · ${Math.round(v.loadKg)}/${v.capacityKg} kg${v.status === "in_use" ? " · in use" : ""}`;
}

export function AssignModal({ shipment, open, onClose, onDone }: { shipment: any; open: boolean; onClose: () => void; onDone: (r: any) => void }) {
  const { drivers, vehicles } = useFleetChoices(open);
  const [driverId, setDriverId] = useState(shipment.driverId ?? "");
  const [vehicleId, setVehicleId] = useState(shipment.vehicleId ?? "");
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  const [warnings, setWarnings] = useState<string[]>([]);
  const handover = !["approved", "assigned", "accepted"].includes(shipment.status);
  return (
    <Modal open={open} title={shipment.driverId ? "Reassign driver and vehicle" : "Assign driver and vehicle"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/shipments/${shipment._id}/assign`, { json: { driverId, vehicleId, reason: reason || undefined } }), (r) => { setWarnings(r.warnings); onDone(r); if (!r.warnings.length) onClose(); }); }}>
        {handover && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-warn">The goods are already on the road. This hands them over to the new driver/vehicle immediately{shipment.status === "on_hold" ? " and resumes the trip" : ""}.</p>}
        <Field label="Driver"><select className="input" value={driverId} onChange={(e) => setDriverId(e.target.value)} required><option value="">Choose…</option>{drivers.map((d) => <option key={d._id} value={d._id} disabled={d.status !== "active" || !d.licenceValid}>{d.name} — {driverNote(d)}</option>)}</select></Field>
        <Field label="Vehicle"><select className="input" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} required><option value="">Choose…</option>{vehicles.map((v) => <option key={v._id} value={v._id} disabled={v.blocks.length > 0}>{v.plate} — {vehicleNote(v)}</option>)}</select></Field>
        {(shipment.driverId || handover) && <Field label="Reason (recorded in the history)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Replacement van after breakdown" /></Field>}
        <ErrorNote error={error} />
        {warnings.length > 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-warn">Assigned, with warnings: {warnings.join("; ")}</div>}
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>{warnings.length ? "Close" : "Cancel"}</button>{!warnings.length && <button className="btn-primary" disabled={busy}>Assign</button>}</div>
      </form>
    </Modal>
  );
}
