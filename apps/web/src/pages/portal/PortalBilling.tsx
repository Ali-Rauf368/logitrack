import { useState } from "react";
import { useApi } from "@/lib/api";
import { date, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { InvoiceStatus, PayModal, StatementView } from "@/components/billing";
import { Card, PageHeader, Stat, Table, Tabs } from "@/components/ui";
import { PortalLayout } from "./PortalLayout";

export default function PortalBilling() {
  const [tab, setTab] = useState<"invoices" | "statement">("invoices");
  const inv = useApi<{ invoices: any[] }>("/api/billing/invoices", { refreshMs: 8000 });
  const st = useApi<any>(tab === "statement" ? "/api/billing/statement" : null);
  const pays = useApi<{ payments: any[] }>("/api/billing/payments", { refreshMs: 8000 });
  const [paying, setPaying] = useState<any>(null);
  const can = useCan();
  const open = (inv.data?.invoices ?? []).filter((i) => i.kind === "invoice" && ["issued", "partially_paid"].includes(i.status));
  const failed = (pays.data?.payments ?? []).filter((p) => p.status === "failed").slice(0, 3);
  return (
    <PortalLayout>
      <PageHeader title="Billing" />
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Stat label="Open invoices" value={open.length} />
        <Stat label="Balance due" value={money(open.reduce((s, i) => s + i.balance, 0))} />
        <Stat label="Overdue" value={money(open.filter((i) => i.overdue).reduce((s, i) => s + i.balance, 0))} tone={open.some((i) => i.overdue) ? "bad" : undefined} />
      </div>
      {failed.length > 0 && <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-bad">Recent card payment failed: {failed[0].failureMessage}. Please try another card.</div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "invoices", label: "Invoices" }, { id: "statement", label: "Statement" }]} />
      <Card pad={false} className="mt-4">
        {tab === "invoices" && <Table rows={inv.data?.invoices} columns={[
          { key: "number", label: "Number", render: (i) => <span className="mono">{i.number}</span> },
          { key: "issuedAt", label: "Issued", render: (i) => date(i.issuedAt) },
          { key: "dueAt", label: "Due", render: (i) => i.kind === "invoice" ? date(i.dueAt) : "" },
          { key: "total", label: "Total", align: "right", render: (i) => money(i.kind === "credit_note" ? -i.total : i.total) },
          { key: "balance", label: "Balance", align: "right", render: (i) => i.balance ? money(i.balance) : "" },
          { key: "status", label: "", render: (i) => <InvoiceStatus inv={i} /> },
          { key: "pay", label: "", render: (i) => i.balance > 0 && can("billing.pay") && <button className="btn-primary btn-sm" onClick={() => setPaying(i)}>Pay</button> },
        ]} />}
        {tab === "statement" && st.data && <div className="p-4"><StatementView s={st.data} /></div>}
      </Card>
      {paying && <PayModal invoice={paying} onClose={() => setPaying(null)} onDone={() => { void inv.reload(); void pays.reload(); }} />}
    </PortalLayout>
  );
}
