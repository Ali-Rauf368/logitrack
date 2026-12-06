import { useState } from "react";
import { useNavigate } from "react-router";
import { api, useApi } from "@/lib/api";
import { date, dateTime, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { InvoiceStatus, StatementView } from "@/components/billing";
import { Badge, Card, PageHeader, Stat, Table, Tabs } from "@/components/ui";

export default function Billing() {
  const [tab, setTab] = useState<"invoices" | "payments" | "statement">("invoices");
  const [filter, setFilter] = useState("");
  const [customerId, setCustomerId] = useState("");
  const inv = useApi<{ invoices: any[] }>(tab === "invoices" ? `/api/billing/invoices?${filter}` : null);
  const pays = useApi<{ payments: any[] }>(tab === "payments" ? "/api/billing/payments" : null, { refreshMs: 10_000 });
  const customers = useApi<{ customers: any[] }>("/api/customers").data?.customers ?? [];
  const st = useApi<any>(tab === "statement" && (customerId || customers[0]) ? `/api/billing/statement?customerId=${customerId || customers[0]._id}` : null);
  const can = useCan();
  const nav = useNavigate();
  const all = inv.data?.invoices ?? [];
  const open = all.filter((i) => i.kind === "invoice" && ["issued", "partially_paid"].includes(i.status));
  return (
    <>
      <PageHeader title="Billing" subtitle="Invoices are issued automatically on delivery (or monthly for account customers)" actions={can("billing.manage") && <button className="btn-secondary" onClick={async () => { const r = await api("/api/billing/run-monthly", { json: {} }); alert(`Issued ${r.issued} monthly invoice(s)`); void inv.reload(); }}>Run monthly billing</button>} />
      {tab === "invoices" && <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Open invoices" value={open.length} />
        <Stat label="Outstanding" value={money(open.reduce((s, i) => s + i.balance, 0))} />
        <Stat label="Overdue" value={money(open.filter((i) => i.overdue).reduce((s, i) => s + i.balance, 0))} tone={open.some((i) => i.overdue) ? "bad" : undefined} />
        <Stat label="Paid (listed)" value={money(all.filter((i) => i.status === "paid").reduce((s, i) => s + i.total, 0))} />
      </div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "invoices", label: "Invoices" }, { id: "payments", label: "Payments" }, { id: "statement", label: "Customer statement" }]} />
      <Card pad={false} className="mt-4" title={tab === "invoices" ? <select className="input w-48 font-normal" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All</option><option value="overdue=true">Overdue</option><option value="status=issued">Issued</option><option value="status=paid">Paid</option><option value="kind=credit_note">Credit notes</option></select> : tab === "statement" ? <select className="input w-64 font-normal" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>{customers.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}</select> : undefined}>
        {tab === "invoices" && <Table rows={all} onRow={(i) => nav(`/billing/invoices/${i._id}`)} columns={[
          { key: "number", label: "Number", render: (i) => <span className="mono">{i.number}</span> },
          { key: "customer", label: "Customer", render: (i) => i.customer?.name },
          { key: "issuedAt", label: "Issued", render: (i) => date(i.issuedAt) },
          { key: "dueAt", label: "Due", render: (i) => i.kind === "invoice" ? date(i.dueAt) : "" },
          { key: "total", label: "Total", align: "right", render: (i) => money(i.kind === "credit_note" ? -i.total : i.total) },
          { key: "balance", label: "Balance", align: "right", render: (i) => i.balance ? money(i.balance) : "" },
          { key: "status", label: "", render: (i) => <InvoiceStatus inv={i} /> },
        ]} />}
        {tab === "payments" && <Table rows={pays.data?.payments} columns={[
          { key: "createdAt", label: "When", render: (p) => dateTime(p.createdAt) },
          { key: "invoiceNumber", label: "Invoice", render: (p) => <span className="mono">{p.invoiceNumber}</span> },
          { key: "customer", label: "Customer" },
          { key: "method", label: "Method", render: (p) => label(p.method) },
          { key: "amount", label: "Amount", align: "right", render: (p) => money(p.amount) },
          { key: "status", label: "", render: (p) => <><Badge tone={p.status === "succeeded" ? "ok" : p.status === "failed" ? "bad" : "warn"}>{p.status}</Badge>{p.failureMessage && <div className="text-xs text-bad">{p.failureMessage}</div>}{p.attempts > 1 && <div className="text-[11px] text-muted">{p.attempts} attempts</div>}</> },
        ]} />}
        {tab === "statement" && st.data && <div className="p-4"><StatementView s={st.data} /></div>}
      </Card>
    </>
  );
}
