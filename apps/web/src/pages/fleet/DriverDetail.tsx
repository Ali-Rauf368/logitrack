import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { date, dateTime, label, time } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, StatusBadge, Table } from "@/components/ui";
import { DriverModal } from "./Drivers";

const CLASSES = ["B", "BE", "C1", "C1E", "C", "CE"];

export default function DriverDetail() {
  const { id } = useParams();
  const { data, reload } = useApi<any>(`/api/drivers/${id}`);
  const vehicles = useApi<{ vehicles: any[] }>("/api/fleet/vehicles").data?.vehicles ?? [];
  const can = useCan();
  const [modal, setModal] = useState<string | null>(null);
  if (!data) return null;
  const d = data.driver;
  return (
    <>
      <PageHeader title={d.name} subtitle={`${d.employeeNo ?? ""} ${d.phone ?? ""} ${d.email ?? ""}`} actions={<div className="flex gap-2">
        <Badge tone={d.status === "active" ? "ok" : "warn"}>{label(d.status)}</Badge>
        {can("drivers.manage") && <button className="btn-secondary" onClick={() => setModal("edit")}>Edit</button>}
        {can("drivers.manage") && <button className="btn-secondary" onClick={() => setModal("licence")}>Add licence</button>}
        {can("shifts.manage") && <button className="btn-primary" onClick={() => setModal("shift")}>Plan shift</button>}
      </div>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Licences" pad={false}>
          <Table rows={data.licences as any[]} columns={[
            { key: "number", label: "Number", render: (l) => <span className="mono">{l.number}</span> },
            { key: "classes", label: "Classes", render: (l) => l.classes.join(", ") },
            { key: "expiresAt", label: "Expires", render: (l) => <span className={new Date(l.expiresAt) < new Date() ? "text-bad" : ""}>{date(l.expiresAt)}</span> },
            { key: "verified", label: "", render: (l) => l.verified ? <Badge tone="ok">verified</Badge> : <Badge>unverified</Badge> },
          ]} />
        </Card>
        <Card title="Shifts" pad={false}>
          <Table rows={data.shifts as any[]} columns={[
            { key: "start", label: "Shift", render: (s) => <>{date(s.start)} {time(s.start)}–{time(s.end)}</> },
            { key: "clock", label: "Clocked", render: (s) => s.clockInAt ? `${time(s.clockInAt)}${s.clockOutAt ? `–${time(s.clockOutAt)}` : ""}` : "—" },
            { key: "status", label: "", render: (s) => <Badge tone={s.status === "active" ? "ok" : "neutral"}>{label(s.status)}</Badge> },
            { key: "x", label: "", render: (s) => can("shifts.manage") && s.status === "planned" && <button className="btn-ghost btn-sm" onClick={async () => { await api(`/api/drivers/shifts/${s._id}`, { method: "DELETE" }); void reload(); }}>Remove</button> },
          ]} />
        </Card>
        <Card title="Assignments" pad={false} className="lg:col-span-2">
          <Table rows={data.assignments as any[]} columns={[
            { key: "at", label: "Assigned", render: (a) => dateTime(a.assignedAt ?? a.createdAt) },
            { key: "ship", label: "Shipment", render: (a) => a.shipment ? <Link className="mono text-accent hover:underline" to={`/shipments/${a.shipmentId}`}>{a.shipment.trackingCode}</Link> : "—" },
            { key: "status", label: "Assignment", render: (a) => <>{label(a.status)}{a.reason && <div className="text-xs text-muted">{a.reason}</div>}</> },
            { key: "ss", label: "Shipment status", render: (a) => a.shipment && <StatusBadge status={a.shipment.status} /> },
          ]} />
        </Card>
      </div>
      {modal === "edit" && <DriverModal driver={d} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "licence" && <LicenceModal driverId={d._id} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "shift" && <ShiftModal driverId={d._id} vehicles={vehicles} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}

function LicenceModal({ driverId, onClose, onDone }: { driverId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ number: "", classes: ["B"], expiresAt: "" });
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Add licence" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(); fd.append("number", f.number); fd.append("classes", f.classes.join(",")); fd.append("expiresAt", f.expiresAt); if (file) fd.append("file", file); void run(() => api(`/api/drivers/${driverId}/licences`, { form: fd }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Number"><input className="input mono" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} required /></Field>
          <Field label="Expires"><input className="input" type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} required /></Field>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">{CLASSES.map((c) => <label key={c} className="flex items-center gap-1"><input type="checkbox" checked={f.classes.includes(c)} onChange={(e) => setF({ ...f, classes: e.target.checked ? [...f.classes, c] : f.classes.filter((x) => x !== c) })} />{c}</label>)}</div>
        <Field label="Scan"><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function ShiftModal({ driverId, vehicles, onClose, onDone }: { driverId: string; vehicles: any[]; onClose: () => void; onDone: () => void }) {
  const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const [f, setF] = useState({ day: tomorrow, from: "07:00", to: "15:30", vehicleId: "" });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Plan shift" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/drivers/${driverId}/shifts`, { json: { start: new Date(`${f.day}T${f.from}`), end: new Date(`${f.day}T${f.to}`), vehicleId: f.vehicleId || undefined } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Day"><input className="input" type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} /></Field>
          <Field label="From"><input className="input" type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="To"><input className="input" type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        <Field label="Vehicle"><select className="input" value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })}><option value="">—</option>{vehicles.map((v) => <option key={v._id} value={v._id}>{v.plate}</option>)}</select></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
