import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, newKey, useAction, useApi } from "@/lib/api";
import { dateTime, km, money } from "@/lib/format";
import { useUser } from "@/lib/session";
import { AddressFields, latLng } from "./shipment";
import { ErrorNote, Field } from "./ui";

interface Item { description: string; quantity: number; weightKg: number; lengthCm?: number; widthCm?: number; heightCm?: number; sku?: string; fragile?: boolean }
const blankItem = (): Item => ({ description: "", quantity: 1, weightKg: 1 });
const emptyAddress = { line1: "", city: "Berlin", postcode: "", country: "DE", location: null as any, contactName: "", contactPhone: "" };

/**
 * Booking: the price is quoted by the server; the confirm call carries an Idempotency-Key that
 * stays the same for this form, so a double click or a retry after a network error can't book twice.
 */
export function BookingForm({ onBooked }: { onBooked: (s: any) => void }) {
  const user = useUser();
  const isCustomer = Boolean(user?.customerId);
  const customers = useApi<{ customers: any[] }>(isCustomer ? null : "/api/customers").data?.customers;
  const account = useApi<any>(isCustomer ? "/api/account" : null).data;
  const warehouses = useApi<{ warehouses: any[] }>("/api/warehouses").data?.warehouses ?? [];
  const [customerId, setCustomerId] = useState("");
  const [serviceLevel, setServiceLevel] = useState("standard");
  const [source, setSource] = useState<"address" | "warehouse">("address");
  const [warehouseId, setWarehouseId] = useState("");
  const [pickup, setPickup] = useState<any>(emptyAddress);
  const [dropoff, setDropoff] = useState<any>(emptyAddress);
  const [items, setItems] = useState<Item[]>([blankItem()]);
  const [reference, setReference] = useState("");
  const [quote, setQuote] = useState<any>(null);
  const [key, setKey] = useState(newKey);
  const { busy, error, run } = useAction();
  const stock = useApi<{ inventory: any[] }>(isCustomer && source === "warehouse" ? "/api/warehouses/my-stock" : !isCustomer && source === "warehouse" && customerId ? `/api/warehouses/inventory?customerId=${customerId}${warehouseId ? `&warehouseId=${warehouseId}` : ""}` : null).data?.inventory ?? [];

  const cust = isCustomer ? account : customers?.find((c) => c._id === customerId);
  useEffect(() => {
    if (cust?.defaultPickup?.location) setPickup({ ...cust.defaultPickup, location: latLng(cust.defaultPickup.location) });
  }, [cust?._id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setQuote(null); }, [customerId, serviceLevel, source, warehouseId, pickup, dropoff, items]);

  const payload = () => ({
    ...(isCustomer ? {} : { customerId }), serviceLevel, reference: reference || undefined,
    ...(source === "warehouse" ? { originWarehouseId: warehouseId } : { pickup: clean(pickup) }),
    dropoff: clean(dropoff),
    items: items.map((i) => ({ ...i, lengthCm: i.lengthCm || undefined, widthCm: i.widthCm || undefined, heightCm: i.heightCm || undefined, sku: i.sku || undefined })),
  });
  const clean = (a: any) => ({ ...a, postcode: a.postcode || "", contactName: a.contactName || undefined, contactPhone: a.contactPhone || undefined });
  const setItem = (i: number, patch: Partial<Item>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const ready = (isCustomer || customerId) && dropoff.location && (source === "warehouse" ? warehouseId : pickup.location) && items.every((i) => i.description && i.weightKg > 0);

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/shipments/quote", { json: payload() }), setQuote); }}>
      <div className="grid gap-3 sm:grid-cols-3">
        {!isCustomer && <Field label="Customer"><select className="input" value={customerId} onChange={(e) => setCustomerId(e.target.value)} required><option value="">Choose…</option>{customers?.filter((c) => c.status === "active").map((c) => <option key={c._id} value={c._id}>{c.name}{c.creditHold ? " (credit hold)" : ""}</option>)}</select></Field>}
        <Field label="Service"><select className="input" value={serviceLevel} onChange={(e) => setServiceLevel(e.target.value)}><option value="standard">Standard (3 days)</option><option value="express">Express (24 h)</option><option value="same_day">Same day</option></select></Field>
        <Field label="Your reference (optional)"><input className="input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="PO-12345" /></Field>
      </div>

      <div className="card card-pad space-y-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <span className="font-semibold">Pick up from</span>
          <label className="flex items-center gap-1.5"><input type="radio" checked={source === "address"} onChange={() => setSource("address")} /> An address</label>
          <label className="flex items-center gap-1.5"><input type="radio" checked={source === "warehouse"} onChange={() => setSource("warehouse")} /> Stock in our warehouse</label>
        </div>
        {source === "address" ? <AddressFields value={pickup} onChange={setPickup} /> : (
          <Field label="Warehouse"><select className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} required><option value="">Choose…</option>{warehouses.map((w) => <option key={w._id} value={w._id}>{w.name}</option>)}</select></Field>
        )}
      </div>

      <div className="card card-pad"><AddressFields title="Deliver to" value={dropoff} onChange={setDropoff} /></div>

      <div className="card card-pad space-y-3">
        <div className="text-sm font-semibold">Items</div>
        {items.map((it, i) => (
          <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[2fr_70px_80px_70px_70px_70px_auto]">
            {source === "warehouse" ? (
              <Field label="Stock item"><select className="input" value={it.sku ?? ""} onChange={(e) => { const s = stock.find((x) => x.sku === e.target.value); setItem(i, { sku: e.target.value, description: s?.description ?? "", weightKg: s?.unitWeightKg ?? 1 }); }} required>
                <option value="">Choose…</option>{stock.filter((s) => !warehouseId || s.warehouseId === warehouseId).map((s) => <option key={s._id} value={s.sku}>{s.sku} · {s.description} ({s.available} available)</option>)}
              </select></Field>
            ) : <Field label="Description"><input className="input" value={it.description} onChange={(e) => setItem(i, { description: e.target.value })} required placeholder="Carton, pallet…" /></Field>}
            <Field label="Qty"><input className="input" type="number" min={1} value={it.quantity} onChange={(e) => setItem(i, { quantity: Number(e.target.value) })} /></Field>
            <Field label="kg each"><input className="input" type="number" min={0.1} step="0.1" value={it.weightKg} onChange={(e) => setItem(i, { weightKg: Number(e.target.value) })} /></Field>
            <Field label="L cm"><input className="input" type="number" min={0} value={it.lengthCm ?? ""} onChange={(e) => setItem(i, { lengthCm: Number(e.target.value) || undefined })} /></Field>
            <Field label="W cm"><input className="input" type="number" min={0} value={it.widthCm ?? ""} onChange={(e) => setItem(i, { widthCm: Number(e.target.value) || undefined })} /></Field>
            <Field label="H cm"><input className="input" type="number" min={0} value={it.heightCm ?? ""} onChange={(e) => setItem(i, { heightCm: Number(e.target.value) || undefined })} /></Field>
            <button type="button" className="btn-ghost p-2" aria-label="Remove item" disabled={items.length === 1} onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
          </div>
        ))}
        <button type="button" className="btn-ghost btn-sm" onClick={() => setItems([...items, blankItem()])}><Plus size={14} /> Add item</button>
      </div>

      <ErrorNote error={error} />
      {quote ? (
        <div className="card card-pad">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-0.5 text-sm">
              <div className="text-xs font-medium text-muted">Price</div>
              <div className="text-2xl font-semibold">{money(quote.price.total)}</div>
              <div className="text-xs text-muted">{money(quote.price.net)} + VAT {money(quote.price.tax)} · {km(quote.distanceKm)} ({quote.distanceSource === "google" ? "traffic-aware route" : "estimated"}) · {quote.chargeableKg} kg chargeable{quote.chargeableKg > quote.weightKg ? " (volumetric)" : ""}</div>
              <div className="text-xs text-muted">Base {money(quote.price.base)} + distance {money(quote.price.distance)} + weight {money(quote.price.weight)} × {quote.price.serviceMultiplier} + fuel {money(quote.price.fuelSurcharge)}{quote.price.discount ? ` − discount ${money(quote.price.discount)}` : ""}</div>
              <div className="text-xs text-muted">Delivery promised by {dateTime(quote.promisedBy)}</div>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => setQuote(null)}>Change</button>
              <button type="button" className="btn-primary" disabled={busy} onClick={() => run(() => api("/api/shipments", { json: payload(), idempotencyKey: key }), (s) => { setKey(newKey()); onBooked(s); })}>Book for {money(quote.price.total)}</button>
            </div>
          </div>
        </div>
      ) : <div className="flex justify-end"><button className="btn-primary" disabled={!ready || busy}>Get price</button></div>}
    </form>
  );
}
