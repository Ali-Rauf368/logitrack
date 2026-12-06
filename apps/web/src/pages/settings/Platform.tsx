import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useAction, useApi } from "@/lib/api";
import { date, money } from "@/lib/format";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table } from "@/components/ui";

export default function Platform() {
  const { data, reload } = useApi<{ companies: any[] }>("/api/platform/companies");
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader title="Platform" subtitle="All tenant companies (super admin)" actions={<button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Company</button>} />
      <Card pad={false}>
        <Table rows={data?.companies} columns={[
          { key: "name", label: "Company", render: (c) => <>{c.name}<div className="text-xs text-muted">since {date(c.createdAt)}</div></> },
          { key: "plan", label: "Plan", render: (c) => <select className="input w-36" value={c.plan} onChange={async (e) => { await api(`/api/platform/companies/${c._id}`, { method: "PATCH", json: { plan: e.target.value } }); void reload(); }}>{["starter", "growth", "enterprise"].map((p) => <option key={p}>{p}</option>)}</select> },
          { key: "members", label: "Members", align: "right" },
          { key: "shipments", label: "Delivered", align: "right" },
          { key: "activeShipments", label: "Active", align: "right" },
          { key: "deliveredRevenue", label: "Revenue", align: "right", render: (c) => money(c.deliveredRevenue) },
          { key: "status", label: "", render: (c) => <button className="btn-ghost btn-sm" onClick={async () => { if (confirm(`${c.status === "active" ? "Suspend" : "Reactivate"} ${c.name}?`)) { await api(`/api/platform/companies/${c._id}`, { method: "PATCH", json: { status: c.status === "active" ? "suspended" : "active" } }); void reload(); } }}><Badge tone={c.status === "active" ? "ok" : "bad"}>{c.status}</Badge></button> },
        ]} />
      </Card>
      {adding && <NewCompany onClose={() => setAdding(false)} onDone={reload} />}
    </>
  );
}

function NewCompany({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", plan: "growth", adminName: "", adminEmail: "" });
  const [out, setOut] = useState<any>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal open title="New company" onClose={onClose}>
      {out ? <div className="space-y-3 text-sm"><p>Created. {out.tempPassword ? <>Admin password: <code className="mono rounded bg-raised px-1">{out.tempPassword}</code> (shown once).</> : null}</p><div className="flex justify-end"><button className="btn-primary" onClick={() => { onDone(); onClose(); }}>Done</button></div></div> : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/platform/companies", { json: f }), setOut); }}>
          <Field label="Company name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label="Plan"><select className="input" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>{["starter", "growth", "enterprise"].map((p) => <option key={p}>{p}</option>)}</select></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Admin name"><input className="input" value={f.adminName} onChange={(e) => setF({ ...f, adminName: e.target.value })} required /></Field>
            <Field label="Admin email"><input className="input" type="email" value={f.adminEmail} onChange={(e) => setF({ ...f, adminEmail: e.target.value })} required /></Field>
          </div>
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
        </form>
      )}
    </Modal>
  );
}
