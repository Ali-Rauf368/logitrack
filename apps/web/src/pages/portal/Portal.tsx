import { Plus } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useApi } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { Card, PageHeader, StatusBadge, Table } from "@/components/ui";
import { PortalLayout } from "./PortalLayout";

export default function Portal() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const { data } = useApi<{ shipments: any[]; total: number }>(`/api/shipments?limit=100${status ? `&status=${status}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`, { refreshMs: 30_000 });
  const account = useApi<any>("/api/account").data;
  const nav = useNavigate();
  return (
    <PortalLayout>
      {account?.creditHold && <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-bad">Your account is on hold: {account.creditHoldReason}. <Link to="/portal/billing" className="underline">Settle open invoices</Link> to book again.</div>}
      <PageHeader title="Your shipments" subtitle={data ? `${data.total} shipments` : undefined} actions={<Link to="/portal/book" className="btn-primary"><Plus size={16} /> Book a shipment</Link>} />
      <div className="mb-3 flex gap-2">
        <input className="input w-60" placeholder="Tracking code or reference" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-44" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option><option value="active">In progress</option><option value="delivered">Delivered</option><option value="exceptions">Problems</option></select>
      </div>
      <Card pad={false}>
        <Table rows={data?.shipments} onRow={(s) => nav(`/portal/shipments/${s._id}`)} columns={[
          { key: "trackingCode", label: "Tracking", render: (s) => <><span className="mono">{s.trackingCode}</span>{s.reference && <div className="text-xs text-muted">{s.reference}</div>}</> },
          { key: "to", label: "To", render: (s) => <>{s.dropoff.contactName}<div className="text-xs text-muted">{s.dropoff.city}</div></> },
          { key: "created", label: "Booked", render: (s) => dateTime(s.createdAt) },
          { key: "eta", label: "Expected", render: (s) => s.deliveredAt ? `Delivered ${dateTime(s.deliveredAt)}` : s.eta ? dateTime(s.eta) : s.promisedBy ? `by ${dateTime(s.promisedBy)}` : "—" },
          { key: "price", label: "Price", align: "right", render: (s) => money(s.price?.total) },
          { key: "status", label: "", render: (s) => <StatusBadge status={s.status} delayed={s.delayed} /> },
        ]} />
      </Card>
    </PortalLayout>
  );
}
