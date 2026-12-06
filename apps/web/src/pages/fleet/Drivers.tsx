import { Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { date, label, time } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table } from "@/components/ui";

export default function Drivers() {
  const { data, reload } = useApi<{ drivers: any[] }>("/api/drivers");
  const can = useCan();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader title="Drivers" subtitle="Licences, shifts and current workload" actions={can("drivers.manage") && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Driver</button>} />
      <Card pad={false}>
        <Table rows={data?.drivers} columns={[
          { key: "name", label: "Driver", render: (d) => <Link to={`/drivers/${d._id}`} className="font-medium hover:underline">{d.name}<div className="text-xs font-normal text-muted">{d.employeeNo} {d.phone}</div></Link> },
          { key: "licence", label: "Licence", render: (d) => d.licenceValid ? <>{d.licenceClasses.join(", ")}<div className="text-xs text-muted">until {date(d.licenceExpiresAt)}</div></> : <Badge tone="bad">no valid licence</Badge> },
          { key: "shift", label: "Shift", render: (d) => d.shift ? <>{d.onShift ? <Badge tone="ok">on shift</Badge> : "Next"} <span className="text-xs text-muted">{time(d.shift.start)}–{time(d.shift.end)}</span></> : <span className="text-muted">—</span> },
          { key: "activeShipments", label: "Active", align: "right" },
          { key: "rating", label: "Rating", align: "right", render: (d) => d.rating ? d.rating.toFixed(1) : "—" },
          { key: "status", label: "", render: (d) => <Badge tone={d.status === "active" ? "ok" : "warn"}>{label(d.status)}</Badge> },
        ]} />
      </Card>
      {adding && <DriverModal onClose={() => setAdding(false)} onDone={reload} />}
    </>
  );
}

export function DriverModal({ driver, onClose, onDone }: { driver?: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: driver?.name ?? "", phone: driver?.phone ?? "", email: driver?.email ?? "", employeeNo: driver?.employeeNo ?? "", status: driver?.status ?? "active" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ""));
  return (
    <Modal open title={driver ? `Edit ${driver.name}` : "New driver"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(driver ? `/api/drivers/${driver._id}` : "/api/drivers", { method: driver ? "PATCH" : "POST", json: clean }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} required /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
          <Field label="Employee no."><input className="input" value={f.employeeNo} onChange={set("employeeNo")} /></Field>
          <Field label="Status"><select className="input" value={f.status} onChange={set("status")}>{["active", "on_leave", "suspended", "terminated"].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
