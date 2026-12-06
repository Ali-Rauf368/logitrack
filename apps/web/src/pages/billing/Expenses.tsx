import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { AuthImage, Badge, Card, PageHeader, Table } from "@/components/ui";

export default function Expenses() {
  const [status, setStatus] = useState("submitted");
  const { data, reload } = useApi<{ expenses: any[] }>(`/api/billing/expenses${status ? `?status=${status}` : ""}`);
  const can = useCan();
  const decide = async (id: string, d: string) => {
    const note = d === "reject" ? prompt("Reason for rejecting") : undefined;
    if (d === "reject" && !note) return;
    await api(`/api/billing/expenses/${id}/${d}`, { json: { note: note ?? undefined } }); void reload();
  };
  return (
    <>
      <PageHeader title="Driver expenses" subtitle="Tolls, parking and fuel paid on the road" actions={<select className="input w-40" value={status} onChange={(e) => setStatus(e.target.value)}><option value="submitted">To review</option><option value="approved">Approved</option><option value="reimbursed">Reimbursed</option><option value="rejected">Rejected</option><option value="">All</option></select>} />
      <Card pad={false}>
        <Table rows={data?.expenses} columns={[
          { key: "incurredAt", label: "Date", render: (e) => date(e.incurredAt) },
          { key: "driver", label: "Driver", render: (e) => <>{e.driver}<div className="mono text-xs text-muted">{e.plate}</div></> },
          { key: "category", label: "Category", render: (e) => <>{label(e.category)}<div className="text-xs text-muted">{e.description}</div></> },
          { key: "amount", label: "Amount", align: "right", render: (e) => money(e.amount) },
          { key: "receipt", label: "Receipt", render: (e) => e.receiptKey ? <AuthImage fileKey={e.receiptKey} alt="receipt" className="h-10 w-10 rounded object-cover" /> : <span className="text-xs text-warn">none</span> },
          { key: "status", label: "", render: (e) => <><Badge tone={e.status === "approved" || e.status === "reimbursed" ? "ok" : e.status === "rejected" ? "bad" : "warn"}>{e.status}</Badge>{e.decisionNote && <div className="text-xs text-muted">{e.decisionNote}</div>}</> },
          { key: "act", label: "", render: (e) => <div className="flex gap-1">
            {e.status === "submitted" && can("expenses.approve") && <><button className="btn-ok btn-sm" onClick={() => decide(e._id, "approve")}>Approve</button><button className="btn-ghost btn-sm" onClick={() => decide(e._id, "reject")}>Reject</button></>}
            {e.status === "approved" && can("billing.manage") && <button className="btn-secondary btn-sm" onClick={() => decide(e._id, "reimburse")}>Mark reimbursed</button>}
          </div> },
        ]} />
      </Card>
    </>
  );
}
