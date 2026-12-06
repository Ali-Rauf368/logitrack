import { Plus, ScanLine } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime, label, num } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Stat, StatusBadge, Table, Tabs } from "@/components/ui";

export default function Warehouse() {
  const ws = useApi<{ warehouses: any[] }>("/api/warehouses");
  const [wid, setWid] = useState<string>("");
  const current = ws.data?.warehouses.find((w) => w._id === wid) ?? ws.data?.warehouses[0];
  const id = current?._id;
  const [tab, setTab] = useState<"queue" | "stock" | "movements">("queue");
  const [q, setQ] = useState("");
  const [low, setLow] = useState(false);
  const queue = useApi<{ inbound: any[]; outbound: any[] }>(id && tab === "queue" ? `/api/warehouses/${id}/queue` : null, { refreshMs: 30_000 });
  const inv = useApi<{ inventory: any[] }>(id && tab === "stock" ? `/api/warehouses/inventory?warehouseId=${id}${q ? `&q=${encodeURIComponent(q)}` : ""}${low ? "&low=true" : ""}` : null);
  const moves = useApi<{ movements: any[] }>(id && tab === "movements" ? `/api/warehouses/movements?warehouseId=${id}` : null);
  const can = useCan();
  const [modal, setModal] = useState<{ kind: "receive" | "adjust" | "transfer"; row?: any } | null>(null);
  const reload = () => { void ws.reload(); void inv.reload(); void moves.reload(); void queue.reload(); };
  return (
    <>
      <PageHeader title="Warehouses" subtitle="Stock per site, inbound and outbound queues, movement history" actions={<div className="flex gap-2">
        <Link to="/scan" className="btn-secondary"><ScanLine size={15} /> Scanner</Link>
        {can("warehouse.manage") && <button className="btn-primary" onClick={() => setModal({ kind: "receive" })}><Plus size={16} /> Receive stock</button>}
      </div>} />
      <div className="mb-4 flex flex-wrap gap-2">{ws.data?.warehouses.map((w) => (
        <button key={w._id} onClick={() => setWid(w._id)} className={w._id === id ? "btn-primary" : "btn-secondary"}><span className="mono">{w.code}</span> {w.name}</button>
      ))}</div>
      {current && <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="SKUs" value={num(current.stock.skus)} />
        <Stat label="Units on hand" value={num(current.stock.units)} />
        <Stat label="Allocated" value={num(current.stock.allocated)} />
        <Stat label="Below reorder" value={current.stock.low} tone={current.stock.low ? "warn" : undefined} />
        <Stat label="Queue" value={`${current.inboundPending} in · ${current.outboundPending} out`} />
      </div>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "queue", label: "Queues" }, { id: "stock", label: "Inventory" }, { id: "movements", label: "Movements" }]} />
      <div className="mt-4">
        {tab === "queue" && <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Outbound (to hand to drivers)" pad={false}><Table rows={queue.data?.outbound} columns={shipCols} /></Card>
          <Card title="Inbound (expected here)" pad={false}><Table rows={queue.data?.inbound} columns={shipCols} /></Card>
        </div>}
        {tab === "stock" && <Card pad={false} title={<div className="flex gap-2"><input className="input w-56" placeholder="SKU, barcode, description" value={q} onChange={(e) => setQ(e.target.value)} /><label className="flex items-center gap-1.5 text-sm font-normal"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} /> Low stock only</label></div>}>
          <Table rows={inv.data?.inventory} columns={[
            { key: "sku", label: "SKU", render: (r) => <><span className="mono">{r.sku}</span><div className="text-xs text-muted">{r.description}</div></> },
            { key: "customer", label: "Owner", render: (r) => r.customer?.name },
            { key: "bin", label: "Bin", render: (r) => <span className="mono">{r.bin ?? "—"}</span> },
            { key: "onHand", label: "On hand", align: "right" },
            { key: "allocated", label: "Allocated", align: "right" },
            { key: "available", label: "Available", align: "right", render: (r) => <span className={r.available <= r.reorderLevel ? "font-medium text-warn" : ""}>{r.available}</span> },
            { key: "act", label: "", render: (r) => can("warehouse.manage") && <div className="flex gap-1"><button className="btn-ghost btn-sm" onClick={() => setModal({ kind: "adjust", row: r })}>Adjust</button><button className="btn-ghost btn-sm" onClick={() => setModal({ kind: "transfer", row: r })}>Transfer</button></div> },
          ]} />
        </Card>}
        {tab === "movements" && <Card pad={false}><Table rows={moves.data?.movements} columns={[
          { key: "at", label: "When", render: (m) => dateTime(m.at ?? m.createdAt) },
          { key: "type", label: "Type", render: (m) => <Badge tone={m.quantity > 0 ? "ok" : "neutral"}>{label(m.type)}</Badge> },
          { key: "sku", label: "SKU", render: (m) => <span className="mono">{m.sku}</span> },
          { key: "quantity", label: "Qty", align: "right", render: (m) => <span className={m.quantity > 0 ? "text-ok" : ""}>{m.quantity > 0 ? "+" : ""}{m.quantity}</span> },
          { key: "ref", label: "Reference", render: (m) => m.trackingCode ? <Link className="mono text-accent hover:underline" to={`/shipments/${m.shipmentId}`}>{m.trackingCode}</Link> : <span className="text-muted">{m.reason}</span> },
          { key: "by", label: "By", render: (m) => m.actor?.name },
        ]} /></Card>}
      </div>
      {modal?.kind === "receive" && id && <ReceiveModal warehouseId={id} onClose={() => setModal(null)} onDone={reload} />}
      {modal?.kind === "adjust" && <AdjustModal row={modal.row} onClose={() => setModal(null)} onDone={reload} />}
      {modal?.kind === "transfer" && <TransferModal row={modal.row} warehouses={ws.data?.warehouses ?? []} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}

const shipCols = [
  { key: "trackingCode", label: "Shipment", render: (s: any) => <Link className="mono text-accent hover:underline" to={`/shipments/${s._id}`}>{s.trackingCode}</Link> },
  { key: "weightKg", label: "Weight", align: "right" as const, render: (s: any) => `${s.weightKg} kg` },
  { key: "status", label: "", render: (s: any) => <StatusBadge status={s.status} /> },
];

function ReceiveModal({ warehouseId, onClose, onDone }: { warehouseId: string; onClose: () => void; onDone: () => void }) {
  const customers = useApi<{ customers: any[] }>("/api/customers").data?.customers ?? [];
  const [f, setF] = useState({ customerId: "", sku: "", barcode: "", description: "", quantity: 10, unitWeightKg: 1 });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Receive stock" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/warehouses/receive", { json: { warehouseId, ...f, customerId: f.customerId || customers[0]?._id, barcode: f.barcode || undefined, description: f.description || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Owner"><select className="input" value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })}>{customers.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="SKU"><input className="input mono" value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} required /></Field>
          <Field label="Barcode" hint="Defaults to the SKU"><input className="input mono" value={f.barcode} onChange={(e) => setF({ ...f, barcode: e.target.value })} /></Field>
          <Field label="Quantity"><input className="input" type="number" min={1} value={f.quantity} onChange={(e) => setF({ ...f, quantity: Number(e.target.value) })} /></Field>
          <Field label="Unit weight (kg)"><input className="input" type="number" step="0.01" value={f.unitWeightKg} onChange={(e) => setF({ ...f, unitWeightKg: Number(e.target.value) })} /></Field>
        </div>
        <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Receive</button></div>
      </form>
    </Modal>
  );
}

function AdjustModal({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: () => void }) {
  const [delta, setDelta] = useState(-1);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title={`Adjust ${row.sku}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/warehouses/inventory/${row._id}/adjust`, { json: { delta, reason } }), () => { onDone(); onClose(); }); }}>
        <p className="text-sm text-muted">{row.onHand} on hand, {row.allocated} allocated. Stock can't go below what is allocated.</p>
        <Field label="Change (+/−)"><input className="input" type="number" value={delta} onChange={(e) => setDelta(Number(e.target.value))} /></Field>
        <Field label="Reason"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder="Cycle count, damaged in storage…" /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Adjust</button></div>
      </form>
    </Modal>
  );
}

function TransferModal({ row, warehouses, onClose, onDone }: { row: any; warehouses: any[]; onClose: () => void; onDone: () => void }) {
  const others = warehouses.filter((w) => w._id !== row.warehouseId);
  const [to, setTo] = useState(others[0]?._id ?? "");
  const [qty, setQty] = useState(1);
  const { busy, error, run } = useAction();
  return (
    <Modal open title={`Transfer ${row.sku}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/warehouses/inventory/${row._id}/transfer`, { json: { toWarehouseId: to, quantity: qty } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="To"><select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{others.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}</select></Field>
          <Field label={`Quantity (max ${row.available})`}><input className="input" type="number" min={1} max={row.available} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></Field>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Transfer</button></div>
      </form>
    </Modal>
  );
}
