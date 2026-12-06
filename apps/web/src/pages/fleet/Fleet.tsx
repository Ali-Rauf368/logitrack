import { Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { date, km, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs } from "@/components/ui";

const TYPES = ["van", "small_truck", "truck", "articulated", "refrigerated"];

export default function Fleet() {
  const [tab, setTab] = useState<"vehicles" | "documents" | "maintenance" | "fuel">("vehicles");
  const can = useCan();
  const [adding, setAdding] = useState<"vehicle" | "fuel" | "maintenance" | null>(null);
  const vehicles = useApi<{ vehicles: any[] }>("/api/fleet/vehicles");
  const docs = useApi<{ documents: any[] }>(tab === "documents" ? "/api/fleet/expiring?days=60" : null);
  const maint = useApi<{ maintenance: any[] }>(tab === "maintenance" ? "/api/fleet/maintenance" : null);
  const fuel = useApi<{ fuel: any[] }>(tab === "fuel" ? "/api/fleet/fuel" : null);
  const reloadAll = () => { void vehicles.reload(); void maint.reload(); void fuel.reload(); };
  return (
    <>
      <PageHeader title="Fleet" subtitle="Vehicles, documents, maintenance and fuel" actions={<div className="flex gap-2">
        {can("fuel.record") && <button className="btn-secondary" onClick={() => setAdding("fuel")}>Log fuel</button>}
        {can("fleet.manage") && <button className="btn-secondary" onClick={() => setAdding("maintenance")}>Schedule maintenance</button>}
        {can("fleet.manage") && <button className="btn-primary" onClick={() => setAdding("vehicle")}><Plus size={16} /> Vehicle</button>}
      </div>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "vehicles", label: "Vehicles" }, { id: "documents", label: "Expiring documents" }, { id: "maintenance", label: "Maintenance" }, { id: "fuel", label: "Fuel" }]} />
      <Card pad={false} className="mt-4">
        {tab === "vehicles" && <Table rows={vehicles.data?.vehicles} columns={[
          { key: "plate", label: "Vehicle", render: (v) => <Link to={`/fleet/${v._id}`} className="hover:underline"><span className="mono font-medium">{v.plate}</span><div className="text-xs text-muted">{v.make} {v.model} · {label(v.type)}</div></Link> },
          { key: "capacity", label: "Load", align: "right", render: (v) => <>{v.loadKg} / {v.capacityKg} kg<div className="text-xs text-muted">{v.activeShipments} shipments</div></> },
          { key: "odo", label: "Odometer", align: "right", render: (v) => km(v.odometerKm) },
          { key: "status", label: "Status", render: (v) => <Badge tone={v.status === "available" ? "ok" : v.status === "in_use" ? "info" : v.status === "maintenance" ? "warn" : "bad"}>{label(v.status)}</Badge> },
          { key: "blocks", label: "Blocks", render: (v) => v.blocks.length ? <span className="text-xs text-bad">{v.blocks.join("; ")}</span> : <span className="text-xs text-ok">Ready</span> },
        ]} />}
        {tab === "documents" && <Table rows={docs.data?.documents} columns={[
          { key: "plate", label: "Vehicle", render: (d) => <Link className="mono hover:underline" to={`/fleet/${d.vehicleId}`}>{d.plate}</Link> },
          { key: "type", label: "Document", render: (d) => label(d.type) },
          { key: "number", label: "Number", render: (d) => <span className="mono">{d.number ?? "—"}</span> },
          { key: "expiresAt", label: "Expires", render: (d) => <span className={new Date(d.expiresAt) < new Date() ? "text-bad" : "text-warn"}>{date(d.expiresAt)}</span> },
        ]} />}
        {tab === "maintenance" && <Table rows={maint.data?.maintenance} columns={[
          { key: "plate", label: "Vehicle", render: (m) => <span className="mono">{m.plate}</span> },
          { key: "kind", label: "Work", render: (m) => <>{label(m.kind)}<div className="text-xs text-muted">{m.description}</div></> },
          { key: "due", label: "Due", render: (m) => <span className={m.overdue ? "text-bad" : ""}>{m.dueDate ? date(m.dueDate) : m.dueOdometerKm ? km(m.dueOdometerKm) : "—"}</span> },
          { key: "cost", label: "Cost", align: "right", render: (m) => m.cost ? money(m.cost) : "—" },
          { key: "status", label: "Status", render: (m) => <Badge tone={m.status === "completed" ? "ok" : m.overdue ? "bad" : m.status === "in_progress" ? "warn" : "neutral"}>{m.overdue ? "overdue" : label(m.status)}</Badge> },
          { key: "act", label: "", render: (m) => can("fleet.manage") && <MaintenanceActions m={m} onDone={reloadAll} /> },
        ]} />}
        {tab === "fuel" && <Table rows={fuel.data?.fuel} columns={[
          { key: "at", label: "Date", render: (f) => date(f.at) },
          { key: "plate", label: "Vehicle", render: (f) => <span className="mono">{f.plate}</span> },
          { key: "liters", label: "Litres", align: "right" },
          { key: "cost", label: "Cost", align: "right", render: (f) => money(f.total) },
          { key: "odo", label: "Odometer", align: "right", render: (f) => km(f.odometerKm) },
          { key: "per100", label: "l/100 km", align: "right", render: (f) => f.litersPer100 ?? "—" },
          { key: "station", label: "Station", render: (f) => f.station ?? "—" },
        ]} />}
      </Card>
      {adding === "vehicle" && <VehicleModal onClose={() => setAdding(null)} onDone={reloadAll} />}
      {adding === "fuel" && <FuelModal vehicles={vehicles.data?.vehicles ?? []} onClose={() => setAdding(null)} onDone={reloadAll} />}
      {adding === "maintenance" && <MaintenanceModal vehicles={vehicles.data?.vehicles ?? []} onClose={() => setAdding(null)} onDone={reloadAll} />}
    </>
  );
}

function MaintenanceActions({ m, onDone }: { m: any; onDone: () => void }) {
  const step = async (s: string, extra: any = {}) => { await api(`/api/fleet/maintenance/${m._id}/${s}`, { json: extra }); onDone(); };
  if (m.status === "scheduled") return <div className="flex gap-1"><button className="btn-secondary btn-sm" onClick={() => step("start")}>Start</button><button className="btn-ghost btn-sm" onClick={() => step("cancel")}>Cancel</button></div>;
  if (m.status === "in_progress") return <button className="btn-ok btn-sm" onClick={() => { const c = prompt("Cost (€)", "0"); if (c != null) void step("complete", { cost: Number(c) }); }}>Complete</button>;
  return null;
}

export function VehicleModal({ vehicle, onClose, onDone }: { vehicle?: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ plate: vehicle?.plate ?? "", make: vehicle?.make ?? "", model: vehicle?.model ?? "", year: vehicle?.year ?? 2024, type: vehicle?.type ?? "van", capacityKg: vehicle?.capacityKg ?? 1200, capacityM3: vehicle?.capacityM3 ?? 10, fuelType: vehicle?.fuelType ?? "diesel", consumptionPer100: vehicle?.consumptionPer100 ?? 10, odometerKm: vehicle?.odometerKm ?? 0 });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value });
  return (
    <Modal open wide title={vehicle ? `Edit ${vehicle.plate}` : "Register vehicle"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(vehicle ? `/api/fleet/vehicles/${vehicle._id}` : "/api/fleet/vehicles", { method: vehicle ? "PATCH" : "POST", json: f }), () => { onDone(); onClose(); }); }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Plate"><input className="input mono uppercase" value={f.plate} onChange={set("plate")} required /></Field>
          <Field label="Make"><input className="input" value={f.make} onChange={set("make")} /></Field>
          <Field label="Model"><input className="input" value={f.model} onChange={set("model")} /></Field>
          <Field label="Type"><select className="input" value={f.type} onChange={set("type")}>{TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
          <Field label="Capacity (kg)"><input className="input" type="number" value={f.capacityKg} onChange={set("capacityKg")} /></Field>
          <Field label="Volume (m³)"><input className="input" type="number" value={f.capacityM3} onChange={set("capacityM3")} /></Field>
          <Field label="Fuel"><select className="input" value={f.fuelType} onChange={set("fuelType")}>{["diesel", "petrol", "electric", "hybrid"].map((t) => <option key={t}>{t}</option>)}</select></Field>
          <Field label="Consumption /100 km"><input className="input" type="number" step="0.1" value={f.consumptionPer100} onChange={set("consumptionPer100")} /></Field>
          <Field label="Odometer (km)"><input className="input" type="number" value={f.odometerKm} onChange={set("odometerKm")} /></Field>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

export function FuelModal({ vehicles, vehicleId, onClose, onDone }: { vehicles: any[]; vehicleId?: string; onClose: () => void; onDone: () => void }) {
  const v0 = vehicles.find((v) => v._id === vehicleId) ?? vehicles[0];
  const [f, setF] = useState({ vehicleId: v0?._id ?? "", liters: 50, pricePerLiter: 1.75, odometerKm: v0?.odometerKm ?? 0, station: "", fullTank: true });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Log fuel" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/fleet/fuel", { json: { ...f, station: f.station || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Vehicle"><select className="input" value={f.vehicleId} onChange={(e) => { const v = vehicles.find((x) => x._id === e.target.value); setF({ ...f, vehicleId: e.target.value, odometerKm: v?.odometerKm ?? 0 }); }}>{vehicles.map((v) => <option key={v._id} value={v._id}>{v.plate}</option>)}</select></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Litres"><input className="input" type="number" step="0.01" value={f.liters} onChange={(e) => setF({ ...f, liters: Number(e.target.value) })} /></Field>
          <Field label="€ / litre"><input className="input" type="number" step="0.001" value={f.pricePerLiter} onChange={(e) => setF({ ...f, pricePerLiter: Number(e.target.value) })} /></Field>
          <Field label="Odometer"><input className="input" type="number" value={f.odometerKm} onChange={(e) => setF({ ...f, odometerKm: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Station"><input className="input" value={f.station} onChange={(e) => setF({ ...f, station: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.fullTank} onChange={(e) => setF({ ...f, fullTank: e.target.checked })} /> Filled to full (used for consumption)</label>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

export function MaintenanceModal({ vehicles, vehicleId, onClose, onDone }: { vehicles: any[]; vehicleId?: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ vehicleId: vehicleId ?? vehicles[0]?._id ?? "", kind: "service", description: "", dueDate: "", vendor: "" });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Schedule maintenance" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/fleet/maintenance", { json: { vehicleId: f.vehicleId, kind: f.kind, description: f.description || undefined, dueDate: f.dueDate || undefined, vendor: f.vendor || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Vehicle"><select className="input" value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })}>{vehicles.map((v) => <option key={v._id} value={v._id}>{v.plate}</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{["service", "inspection", "tyres", "repair"].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
          <Field label="Due date"><input className="input" type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        </div>
        <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Workshop"><input className="input" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Schedule</button></div>
      </form>
    </Modal>
  );
}
