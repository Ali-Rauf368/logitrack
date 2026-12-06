import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useAction, useApi } from "@/lib/api";
import { ago, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { AddressFields, latLng } from "@/components/shipment";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table } from "@/components/ui";

export default function Customers() {
  const { data, reload } = useApi<{ customers: any[] }>("/api/customers");
  const [editing, setEditing] = useState<any>(null);
  const can = useCan();
  return (
    <>
      <PageHeader title="Customers" subtitle="Accounts, billing terms and credit status" actions={can("customers.manage") && <button className="btn-primary" onClick={() => setEditing({})}><Plus size={16} /> Customer</button>} />
      <Card pad={false}>
        <Table rows={data?.customers} onRow={can("customers.manage") ? setEditing : undefined} columns={[
          { key: "name", label: "Customer", render: (c) => <><div className="font-medium">{c.name}</div><div className="mono text-xs text-muted">{c.code}</div></> },
          { key: "billingMode", label: "Billing", render: (c) => <>{label(c.billingMode)}<div className="text-xs text-muted">{c.paymentTermsDays} days{c.discountPct ? ` · ${c.discountPct}% discount` : ""}</div></> },
          { key: "shipments", label: "Shipments", align: "right", render: (c) => <>{c.shipments}<div className="text-xs text-muted">{c.lastShipmentAt ? ago(c.lastShipmentAt) : ""}</div></> },
          { key: "openBalance", label: "Open balance", align: "right", render: (c) => <>{money(c.openBalance)}{c.overdue > 0 && <div className="text-xs text-bad">{money(c.overdue)} overdue</div>}</> },
          { key: "status", label: "", render: (c) => <>{c.creditHold ? <Badge tone="bad">credit hold</Badge> : <Badge tone={c.status === "active" ? "ok" : "neutral"}>{c.status}</Badge>}{c.failedPayments > 0 && <div className="text-[11px] text-warn">{c.failedPayments} failed payment{c.failedPayments > 1 ? "s" : ""}</div>}</> },
        ]} />
      </Card>
      {editing && <CustomerModal customer={editing} onClose={() => setEditing(null)} onDone={reload} />}
    </>
  );
}

function CustomerModal({ customer, onClose, onDone }: { customer: any; onClose: () => void; onDone: () => void }) {
  const isNew = !customer._id;
  const [f, setF] = useState({ name: customer.name ?? "", code: customer.code ?? "", email: customer.email ?? "", phone: customer.phone ?? "", vatId: customer.vatId ?? "", billingMode: customer.billingMode ?? "per_shipment", paymentTermsDays: customer.paymentTermsDays ?? 14, creditLimit: customer.creditLimit ?? 5000, discountPct: customer.discountPct ?? 0, status: customer.status ?? "active" });
  const [pickup, setPickup] = useState<any>(customer.defaultPickup ? { ...customer.defaultPickup, location: latLng(customer.defaultPickup.location) } : { line1: "", city: "Berlin", postcode: "", location: null });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value });
  const body = () => ({ ...f, email: f.email || undefined, phone: f.phone || undefined, vatId: f.vatId || undefined, ...(pickup.location ? { defaultPickup: { ...pickup, postcode: pickup.postcode ?? "" } } : {}), ...(isNew ? {} : { code: undefined }) });
  return (
    <Modal open wide title={isNew ? "New customer" : customer.name} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(() => api(isNew ? "/api/customers" : `/api/customers/${customer._id}`, { method: isNew ? "POST" : "PATCH", json: body() }), () => { onDone(); onClose(); }); }}>
        {customer.creditHold && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-bad">
            <span>On credit hold: {customer.creditHoldReason}. New bookings are refused.</span>
            <button type="button" className="btn-secondary btn-sm" onClick={() => run(() => api(`/api/customers/${customer._id}`, { method: "PATCH", json: { creditHold: false } }), () => { onDone(); onClose(); })}>Lift hold</button>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name"><input className="input" value={f.name} onChange={set("name")} required /></Field>
          <Field label="Code"><input className="input mono uppercase" value={f.code} onChange={set("code")} required disabled={!isNew} /></Field>
          <Field label="VAT ID"><input className="input" value={f.vatId} onChange={set("vatId")} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
          <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} /></Field>
          <Field label="Status"><select className="input" value={f.status} onChange={set("status")}><option value="active">Active</option><option value="inactive">Inactive</option></select></Field>
          <Field label="Billing"><select className="input" value={f.billingMode} onChange={set("billingMode")}><option value="per_shipment">Invoice each delivery</option><option value="monthly">Monthly invoice</option></select></Field>
          <Field label="Payment terms (days)"><input className="input" type="number" min={0} max={120} value={f.paymentTermsDays} onChange={set("paymentTermsDays")} /></Field>
          <Field label="Discount (%)"><input className="input" type="number" min={0} max={50} step="0.5" value={f.discountPct} onChange={set("discountPct")} /></Field>
        </div>
        <AddressFields title="Default pickup address" value={pickup} onChange={setPickup} />
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
