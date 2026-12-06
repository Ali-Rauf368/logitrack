import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useApi } from "@/lib/api";
import { ago, dateTime, km, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { useSocketEvent } from "@/lib/socket";
import { Card, PageHeader, StatusBadge, Table } from "@/components/ui";
import { RouteLine } from "@/components/shipment";

const FILTERS = [
  { id: "", label: "All" }, { id: "requested", label: "To approve" }, { id: "approved", label: "To dispatch" },
  { id: "assigned,accepted,picked_up,in_transit,out_for_delivery", label: "On the way" }, { id: "exceptions", label: "Exceptions" }, { id: "delayed", label: "Delayed" },
  { id: "delivered", label: "Delivered" }, { id: "returned,cancelled,rejected,damaged,lost", label: "Closed" },
];

export default function Shipments() {
  const [params, setParams] = useSearchParams();
  const filter = params.get("f") ?? "";
  const [q, setQ] = useState(params.get("q") ?? "");
  const page = Number(params.get("page") ?? 1);
  const qs = new URLSearchParams({ page: String(page), limit: "50" });
  if (filter === "exceptions") qs.set("exceptions", "true"); else if (filter === "delayed") qs.set("delayed", "true"); else if (filter) qs.set("status", filter);
  if (params.get("q")) qs.set("q", params.get("q")!);
  const { data, reload } = useApi<{ shipments: any[]; total: number }>(`/api/shipments?${qs}`);
  useSocketEvent("shipment:update", () => void reload());
  const navigate = useNavigate();
  const can = useCan();
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); if (k !== "page") n.delete("page"); setParams(n); };
  return (
    <>
      <PageHeader title="Shipments" subtitle={data ? `${data.total} shipments` : undefined} actions={can("shipments.create") && <Link to="/shipments/new" className="btn-primary"><Plus size={16} /> New shipment</Link>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">{FILTERS.map((f) => <button key={f.id} className={f.id === filter ? "btn-primary btn-sm" : "btn-secondary btn-sm"} onClick={() => set("f", f.id)}>{f.label}</button>)}</div>
        <form className="relative ml-auto w-full sm:w-72" onSubmit={(e) => { e.preventDefault(); set("q", q); }}>
          <Search size={15} className="absolute left-3 top-2.5 text-subtle" />
          <input className="input pl-9" placeholder="Tracking code, reference, city…" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
      </div>
      <Card pad={false}>
        <Table rows={data?.shipments} onRow={(s) => navigate(`/shipments/${s._id}`)} columns={[
          { key: "trackingCode", label: "Tracking", render: (s) => <><div className="mono text-sm">{s.trackingCode}</div>{s.reference && <div className="text-xs text-muted">{s.reference}</div>}</> },
          { key: "route", label: "Route", render: (s) => <><RouteLine from={s.pickup} to={s.dropoff} /><div className="text-xs text-muted">{km(s.distanceKm)} · {s.weightKg} kg · {label(s.serviceLevel)}</div></> },
          { key: "status", label: "Status", render: (s) => <><StatusBadge status={s.status} delayed={s.delayed} />{s.exception?.reason && <div className="mt-0.5 max-w-[220px] truncate text-xs text-warn">{s.exception.reason}</div>}</> },
          { key: "promisedBy", label: "Promised", render: (s) => <span className="text-muted">{dateTime(s.promisedBy)}</span> },
          { key: "eta", label: "ETA", render: (s) => (s.eta && !["delivered", "cancelled", "returned"].includes(s.status) ? dateTime(s.eta) : "—") },
          { key: "price", label: "Price", align: "right", render: (s) => money(s.price?.total) },
          { key: "createdAt", label: "Booked", render: (s) => <span className="text-muted">{ago(s.createdAt)}</span> },
        ]} />
        {data && data.total > 50 && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm">
            <button className="btn-ghost btn-sm" disabled={page <= 1} onClick={() => set("page", String(page - 1))}>Previous</button>
            <span className="text-muted">Page {page} of {Math.ceil(data.total / 50)}</span>
            <button className="btn-ghost btn-sm" disabled={page * 50 >= data.total} onClick={() => set("page", String(page + 1))}>Next</button>
          </div>
        )}
      </Card>
    </>
  );
}
