import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, useApi } from "@/lib/api";
import { date, dateTime, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { InvoiceStatus, PayModal } from "@/components/billing";
import { Badge, Card, PageHeader, Table } from "@/components/ui";

export default function InvoiceDetail() {
  const { id } = useParams();
  const { data, reload } = useApi<any>(`/api/billing/invoices/${id}`, { refreshMs: 8000 });
  const can = useCan();
  const [paying, setPaying] = useState(false);
  if (!data) return null;
  const inv = data.invoice;
  const openInv = inv.kind === "invoice" && ["issued", "partially_paid"].includes(inv.status);
  return (
    <>
      <PageHeader title={<span className="mono">{inv.number}</span>} subtitle={<>{data.customer?.name} · issued {date(inv.issuedAt)}{inv.dueAt ? ` · due ${date(inv.dueAt)}` : ""}</>} actions={<div className="flex gap-2">
        <InvoiceStatus inv={inv} />
        {openInv && (can("billing.manage") || can("billing.pay")) && <button className="btn-primary" onClick={() => setPaying(true)}>Record payment</button>}
        {inv.kind === "invoice" && inv.status !== "void" && can("billing.manage") && <button className="btn-secondary" onClick={async () => { const reason = prompt("Reason for the credit note"); if (!reason) return; const a = prompt("Amount (empty = full remaining)"); await api(`/api/billing/invoices/${id}/credit`, { json: { reason, amount: a ? Number(a) : undefined } }); void reload(); }}>Credit note</button>}
        {openInv && inv.amountPaid === 0 && can("billing.manage") && <button className="btn-danger" onClick={async () => { const reason = prompt("Reason for voiding"); if (reason) { await api(`/api/billing/invoices/${id}/void`, { json: { reason } }); void reload(); } }}>Void</button>}
      </div>} />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <Card pad={false}>
          <Table rows={inv.lines.map((l: any, i: number) => ({ ...l, _id: String(i) }))} columns={[
            { key: "description", label: "Description", render: (l: any) => <>{l.description}{l.shipmentId && <> · <Link className="text-accent hover:underline" to={`/shipments/${l.shipmentId}`}>shipment</Link></>}</> },
            { key: "quantity", label: "Qty", align: "right" },
            { key: "unitPrice", label: "Unit", align: "right", render: (l: any) => money(l.unitPrice) },
            { key: "amount", label: "Amount", align: "right", render: (l: any) => money(l.amount) },
          ]} />
          <div className="space-y-1 border-t border-line p-4 text-right text-sm">
            <div>Subtotal {money(inv.subtotal)}</div>
            <div>VAT {(inv.taxRate * 100).toFixed(0)}% {money(inv.tax)}</div>
            <div className="text-base font-semibold">Total {money(inv.total)}</div>
            {inv.credited > 0 && <div className="text-muted">Credited −{money(inv.credited)}</div>}
            {inv.amountPaid > 0 && <div className="text-muted">Paid −{money(inv.amountPaid)}</div>}
            {inv.kind === "invoice" && <div className="font-medium">Balance {money(inv.balance)}</div>}
          </div>
        </Card>
        <div className="space-y-4">
          <Card title="Payments" pad={false}>
            {!data.payments.length && <p className="p-4 text-sm text-muted">No payments yet.</p>}
            <ul>{data.payments.map((p: any) => <li key={p._id} className="border-b border-line px-4 py-2 text-sm last:border-0"><div className="flex justify-between"><span>{label(p.method)} {money(p.amount)}</span><Badge tone={p.status === "succeeded" ? "ok" : p.status === "failed" ? "bad" : "warn"}>{p.status}</Badge></div><div className="text-xs text-muted">{dateTime(p.createdAt)}{p.failureMessage ? ` · ${p.failureMessage}` : ""}</div></li>)}</ul>
          </Card>
          {data.credits?.length > 0 && <Card title="Credit notes" pad={false}><ul>{data.credits.map((c: any) => <li key={c._id} className="flex justify-between border-b border-line px-4 py-2 text-sm last:border-0"><Link className="mono text-accent" to={`/billing/invoices/${c._id}`}>{c.number}</Link><span>{money(c.total)}</span></li>)}</ul></Card>}
        </div>
      </div>
      {paying && <PayModal staff={can("billing.manage")} invoice={inv} onClose={() => setPaying(false)} onDone={reload} />}
    </>
  );
}
