import { Upload } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { date, dateTime, km, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table } from "@/components/ui";
import { FuelModal, MaintenanceModal, VehicleModal } from "./Fleet";

export default function VehicleDetail() {
  const { id } = useParams();
  const { data, reload } = useApi<any>(`/api/fleet/vehicles/${id}`);
  const can = useCan();
  const [modal, setModal] = useState<string | null>(null);
  if (!data) return null;
  const v = data.vehicle;
  return (
    <>
      <PageHeader title={<span className="mono">{v.plate}</span>} subtitle={`${v.make ?? ""} ${v.model ?? ""} · ${label(v.type)} · ${v.capacityKg} kg · ${km(v.odometerKm)}`} actions={<div className="flex flex-wrap gap-2">
        <Badge tone={v.status === "available" ? "ok" : v.status === "in_use" ? "info" : "warn"}>{label(v.status)}</Badge>
        {can("fleet.manage") && <button className="btn-secondary" onClick={() => setModal("edit")}>Edit</button>}
        {can("fleet.manage") && <button className="btn-secondary" onClick={() => setModal("doc")}><Upload size={14} /> Document</button>}
        {can("fuel.record") && <button className="btn-secondary" onClick={() => setModal("fuel")}>Log fuel</button>}
        {can("fleet.manage") && <button className="btn-secondary" onClick={() => setModal("maint")}>Maintenance</button>}
        {can("fleet.manage") && v.status !== "out_of_service" && <button className="btn-danger" onClick={async () => { const d = prompt("Describe the breakdown"); if (d) { await api(`/api/fleet/vehicles/${id}/breakdown`, { json: { description: d } }); void reload(); } }}>Report breakdown</button>}
      </div>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Documents" pad={false}>
          <Table rows={data.documents as any[]} columns={[
            { key: "type", label: "Type", render: (d) => label(d.type) },
            { key: "number", label: "Number", render: (d) => <span className="mono">{d.number ?? "—"}</span> },
            { key: "expiresAt", label: "Expires", render: (d) => d.expiresAt ? <span className={new Date(d.expiresAt) < new Date() ? "text-bad" : ""}>{date(d.expiresAt)}</span> : "—" },
            { key: "file", label: "", render: (d) => d.fileKey && <a className="text-accent hover:underline" href="#" onClick={async (e) => { e.preventDefault(); const { blobUrl } = await import("@/lib/api"); window.open(await blobUrl(`/api/system/files/${d.fileKey}`)); }}>View</a> },
          ]} />
        </Card>
        <Card title="Maintenance" pad={false}>
          <Table rows={data.maintenance as any[]} columns={[
            { key: "kind", label: "Work", render: (m) => <>{label(m.kind)}<div className="text-xs text-muted">{m.description}</div></> },
            { key: "when", label: "When", render: (m) => date(m.completedAt ?? m.dueDate ?? m.createdAt) },
            { key: "cost", label: "Cost", align: "right", render: (m) => m.cost ? money(m.cost) : "—" },
            { key: "status", label: "", render: (m) => <Badge tone={m.status === "completed" ? "ok" : "warn"}>{label(m.status)}</Badge> },
          ]} />
        </Card>
        <Card title="Fuel" pad={false} className="lg:col-span-2">
          <Table rows={data.fuel as any[]} columns={[
            { key: "at", label: "When", render: (f) => dateTime(f.at) },
            { key: "liters", label: "Litres", align: "right" },
            { key: "total", label: "Cost", align: "right", render: (f) => money(f.total) },
            { key: "odometerKm", label: "Odometer", align: "right", render: (f) => km(f.odometerKm) },
            { key: "per100", label: "l/100 km", align: "right", render: (f) => f.litersPer100 ? <span className={f.litersPer100 > v.consumptionPer100 * 1.15 ? "text-bad" : ""}>{f.litersPer100}</span> : "—" },
          ]} />
        </Card>
      </div>
      {modal === "edit" && <VehicleModal vehicle={v} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "fuel" && <FuelModal vehicles={[v]} vehicleId={v._id} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "maint" && <MaintenanceModal vehicles={[v]} vehicleId={v._id} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "doc" && <DocumentModal vehicleId={v._id} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}

function DocumentModal({ vehicleId, onClose, onDone }: { vehicleId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ type: "insurance", number: "", expiresAt: "" });
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Upload document" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(); fd.append("type", f.type); if (f.number) fd.append("number", f.number); if (f.expiresAt) fd.append("expiresAt", f.expiresAt); if (file) fd.append("file", file); void run(() => api(`/api/fleet/vehicles/${vehicleId}/documents`, { method: "POST", form: fd }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{["registration", "insurance", "inspection", "emissions", "permit", "other"].map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
          <Field label="Expires"><input className="input" type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field>
        </div>
        <Field label="Number"><input className="input" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
        <Field label="File (PDF or image)"><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Upload</button></div>
      </form>
    </Modal>
  );
}
