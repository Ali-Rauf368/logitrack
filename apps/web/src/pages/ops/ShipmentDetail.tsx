import { MapPin, Printer, Truck } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, blobUrl, useAction, useApi } from "@/lib/api";
import { dateTime, duration, km, label, money } from "@/lib/format";
import { useCan, useUser } from "@/lib/session";
import { useSocketEvent, useWatchShipment } from "@/lib/socket";
import { AssignModal } from "@/components/assign";
import { COLORS, MapView, type Pin } from "@/components/map";
import { ActionButtons, AddressFields, Timeline, addressLine, latLng } from "@/components/shipment";
import { AuthImage, Badge, Card, ErrorNote, Field, Modal, PageHeader, Spinner, StatusBadge } from "@/components/ui";

export default function ShipmentDetail() {
  const { id } = useParams();
  const { data: s, reload, setData, error } = useApi<any>(`/api/shipments/${id}`);
  const history = useApi<{ points: any[] }>(`/api/shipments/${id}/history`);
  const [live, setLive] = useState<any>(null);
  const [modal, setModal] = useState<null | "assign" | "address" | "damage" | "label">(null);
  const can = useCan();
  useWatchShipment(id);
  useSocketEvent("shipment:location", (p) => { if (p.shipmentId === id) setLive(p); });
  useSocketEvent("shipment:event", (p) => { if (p.shipment.id === id) void reload(); });
  if (error) return <ErrorNote error={error} />;
  if (!s) return <Spinner />;

  const pickup = latLng(s.pickup.location), drop = latLng(s.dropoff.location);
  const pos = live ?? (s.tracking?.active && s.tracking.location ? { ...latLng(s.tracking.location), eta: s.tracking.eta, distanceRemainingKm: s.tracking.distanceRemainingKm } : null);
  const pins: Pin[] = [
    ...(pickup ? [{ id: "p", ...pickup, color: COLORS.pickup, label: "A", popup: <>Pickup: {addressLine(s.pickup)}</> }] : []),
    ...(drop ? [{ id: "d", ...drop, color: s.status === "delivered" ? COLORS.delivered : COLORS.dropoff, label: "B", popup: <>Drop-off: {addressLine(s.dropoff)}</> }] : []),
    ...(pos ? [{ id: "v", lat: pos.lat, lng: pos.lng, color: COLORS.vehicle, size: 26, label: "🚚", popup: <>ETA {dateTime(pos.eta)} · {km(pos.distanceRemainingKm)} to go</> }] : []),
    ...(s.pod?.location ? [{ id: "pod", ...latLng(s.pod.location)!, color: s.pod.flagged ? COLORS.problem : COLORS.delivered, size: 14, popup: <>Proof of delivery ({s.pod.distanceFromDropoffM} m from address)</> }] : []),
  ];
  const trail = (history.data?.points ?? []).map((p) => [p.lat, p.lng] as [number, number]);
  const canReassign = can("dispatch.assign") && ["approved", "assigned", "accepted", "picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning"].includes(s.status);
  const canAddress = (can("shipments.manage")) && ["requested", "approved", "assigned", "accepted", "picked_up", "in_transit", "failed_attempt", "on_hold"].includes(s.status) && !s.destinationWarehouseId;
  const canDamage = can("shipments.manage") && ["picked_up", "in_transit", "on_hold", "out_for_delivery", "failed_attempt", "returning", "delivered"].includes(s.status);

  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2"><span className="mono">{s.trackingCode}</span><StatusBadge status={s.status} delayed={s.delayed} /></span>}
        subtitle={<>{s.customer?.name} · {label(s.serviceLevel)}{s.reference ? ` · ref ${s.reference}` : ""} · booked {dateTime(s.createdAt)} by {s.createdBy?.name}</>}
        actions={<>
          <button className="btn-secondary btn-sm" onClick={() => setModal("label")}><Printer size={14} /> Label</button>
          {canAddress && <button className="btn-secondary btn-sm" onClick={() => setModal("address")}><MapPin size={14} /> Change address</button>}
          {canDamage && <button className="btn-secondary btn-sm" onClick={() => setModal("damage")}>Report damage</button>}
          {canReassign && <button className="btn-primary btn-sm" onClick={() => setModal("assign")}><Truck size={14} /> {s.driverId ? "Reassign" : "Assign"}</button>}
        </>}
      />
      {s.exception?.reason && !["delivered"].includes(s.status) && <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-warn"><b>{label(s.exception.type)}:</b> {s.exception.reason} <span className="text-xs">({dateTime(s.exception.at)})</span></div>}
      <div className="mb-4"><ActionButtons shipment={s} onDone={setData} /></div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <MapView height={380} pins={pins} lines={[...(trail.length > 1 ? [{ id: "trail", points: trail, color: COLORS.vehicle }] : []), ...(pickup && drop ? [{ id: "plan", points: [[pickup.lat, pickup.lng], [drop.lat, drop.lng]] as [number, number][], color: "#94a3b8", dashed: true, weight: 2 }] : [])]} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Card title="Pickup"><Addr a={s.pickup} />{s.pickedUpAt && <p className="mt-2 text-xs text-muted">Collected {dateTime(s.pickedUpAt)}</p>}</Card>
            <Card title="Delivery"><Addr a={s.dropoff} /><p className="mt-2 text-xs text-muted">Promised by {dateTime(s.promisedBy)}{s.eta && !s.deliveredAt ? ` · ETA ${dateTime(pos?.eta ?? s.eta)}` : ""}{s.deliveredAt ? ` · delivered ${dateTime(s.deliveredAt)}` : ""}</p></Card>
          </div>
          <Card title="History">{s.events?.length ? <Timeline events={s.events} /> : null}</Card>
        </div>
        <div className="space-y-4">
          <Card title="Shipment">
            <dl className="grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-muted">Distance</dt><dd>{km(s.distanceKm)} · {duration(s.durationMin)}</dd>
              <dt className="text-muted">Weight</dt><dd>{s.weightKg} kg ({s.price?.chargeableKg} chargeable)</dd>
              <dt className="text-muted">Packages</dt><dd>{s.packages}</dd>
              <dt className="text-muted">Attempts</dt><dd>{s.attempts}</dd>
              <dt className="text-muted">Driver</dt><dd>{s.driverId ? <DriverName id={s.driverId} /> : "—"}</dd>
              <dt className="text-muted">Route</dt><dd>{s.routeId ? <Link className="text-accent hover:underline" to={`/routes?id=${s.routeId}`}>View route</Link> : "—"}</dd>
            </dl>
            <ul className="mt-3 space-y-1 border-t border-line pt-3 text-sm">{s.items.map((i: any) => <li key={i._id} className="flex justify-between gap-2"><span>{i.quantity}× {i.description}{i.sku ? <span className="mono text-xs text-muted"> {i.sku}</span> : null}</span><span className="text-muted">{i.weightKg} kg</span></li>)}</ul>
          </Card>
          {s.price && <Card title="Price">
            <dl className="grid grid-cols-2 gap-y-1 text-sm">
              <dt className="text-muted">Base</dt><dd className="text-right">{money(s.price.base)}</dd>
              <dt className="text-muted">Distance</dt><dd className="text-right">{money(s.price.distance)}</dd>
              <dt className="text-muted">Weight</dt><dd className="text-right">{money(s.price.weight)}</dd>
              <dt className="text-muted">Service ×{s.price.serviceMultiplier}</dt><dd />
              <dt className="text-muted">Fuel surcharge</dt><dd className="text-right">{money(s.price.fuelSurcharge)}</dd>
              {s.price.discount > 0 && <><dt className="text-muted">Discount</dt><dd className="text-right">−{money(s.price.discount)}</dd></>}
              <dt className="text-muted">VAT</dt><dd className="text-right">{money(s.price.tax)}</dd>
              <dt className="font-medium">Total</dt><dd className="text-right font-medium">{money(s.price.total)}</dd>
            </dl>
            {s.invoiceId && <Link to={`/billing/invoices/${s.invoiceId}`} className="mt-2 inline-block text-sm text-accent hover:underline">Open invoice</Link>}
          </Card>}
          {s.pod?.recipientName && <Card title="Proof of delivery">
            <p className="text-sm">Received by <b>{s.pod.recipientName}</b> at {dateTime(s.pod.at)}</p>
            <p className={s.pod.flagged ? "text-sm text-bad" : "text-xs text-muted"}>{s.pod.distanceFromDropoffM != null ? `${s.pod.distanceFromDropoffM} m from the address` : "No location recorded"}{s.pod.flagged ? " — flagged for review" : ""}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {s.pod.signatureKey && <AuthImage fileKey={s.pod.signatureKey} alt="Signature" className="h-24 w-full rounded-lg border border-line bg-white object-contain" />}
              {s.pod.photoKey && <AuthImage fileKey={s.pod.photoKey} alt="Photo" className="h-24 w-full rounded-lg object-cover" />}
            </div>
          </Card>}
          {s.damage?.severity && <Card title="Damage report"><Badge tone={s.damage.severity === "minor" ? "warn" : "bad"}>{s.damage.severity}</Badge><p className="mt-1 text-sm">{s.damage.description}</p>{s.damage.photoKey && <AuthImage fileKey={s.damage.photoKey} alt="Damage photo" className="mt-2 h-32 w-full rounded-lg object-cover" />}</Card>}
        </div>
      </div>

      {modal === "assign" && <AssignModal shipment={s} open onClose={() => setModal(null)} onDone={(r) => setData(r.shipment)} />}
      {modal === "address" && <AddressModal shipment={s} onClose={() => setModal(null)} onDone={setData} />}
      {modal === "damage" && <DamageModal shipment={s} onClose={() => setModal(null)} onDone={setData} />}
      {modal === "label" && <LabelModal shipment={s} onClose={() => setModal(null)} />}
    </>
  );
}

function Addr({ a }: { a: any }) {
  return <div className="text-sm"><div>{a.line1}</div><div>{a.postcode} {a.city}</div>{a.contactName && <div className="mt-1 text-muted">{a.contactName}{a.contactPhone ? ` · ${a.contactPhone}` : ""}</div>}</div>;
}

function DriverName({ id }: { id: string }) {
  const user = useUser();
  const { data } = useApi<{ drivers: any[] }>(user?.permissions.includes("drivers.read") || user?.permissions.includes("dispatch.assign") ? "/api/drivers" : null);
  const d = data?.drivers.find((x) => x._id === id);
  return d ? <Link to={`/drivers/${id}`} className="text-accent hover:underline">{d.name}</Link> : <span>Assigned</span>;
}

export function AddressModal({ shipment, onClose, onDone }: { shipment: any; onClose: () => void; onDone: (s: any) => void }) {
  const [a, setA] = useState<any>({ ...shipment.dropoff, location: latLng(shipment.dropoff.location) });
  const [reason, setReason] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open wide title="Change delivery address" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/shipments/${shipment._id}/address`, { json: { dropoff: { ...a, postcode: a.postcode ?? "" }, reason } }), (s) => { onDone(s); onClose(); }); }}>
        <AddressFields value={a} onChange={setA} />
        <Field label="Reason"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="Customer asked to deliver to their store" /></Field>
        <p className="text-xs text-muted">The price is recalculated for the new distance; the difference is recorded. The driver is notified.</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save address</button></div>
      </form>
    </Modal>
  );
}

function DamageModal({ shipment, onClose, onDone }: { shipment: any; onClose: () => void; onDone: (s: any) => void }) {
  const [severity, setSeverity] = useState("minor");
  const [description, setDescription] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Report damage" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/api/shipments/${shipment._id}/damage`, { json: { severity, description } }), (s) => { onDone(s); onClose(); }); }}>
        <Field label="Severity"><select className="input" value={severity} onChange={(e) => setSeverity(e.target.value)}><option value="minor">Minor: deliver anyway</option><option value="major">Major: deliver, customer decides</option><option value="total">Total: goods unusable, stop delivery</option></select></Field>
        <Field label="What happened?"><textarea className="input min-h-[90px]" value={description} onChange={(e) => setDescription(e.target.value)} required /></Field>
        {severity === "total" && <p className="text-xs text-warn">The shipment ends as damaged; if it was invoiced, a credit note is issued automatically.</p>}
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-danger" disabled={busy}>Report</button></div>
      </form>
    </Modal>
  );
}

function LabelModal({ shipment, onClose }: { shipment: any; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { void blobUrl(`/api/shipments/${shipment._id}/label.svg`).then(setSrc); }, [shipment._id]);
  return (
    <Modal open title="Shipping label" onClose={onClose}>
      <div id="label" className="mx-auto w-72 rounded-lg border-2 border-ink p-4 text-sm">
        <div className="flex items-center justify-between"><b>LogiTrack</b><span className="text-xs uppercase">{label(shipment.serviceLevel)}</span></div>
        {src && <img src={src} alt="QR code" className="mx-auto my-3 h-40 w-40" />}
        <div className="text-center font-mono text-lg font-bold tracking-widest">{shipment.trackingCode}</div>
        <div className="mt-3 border-t border-ink pt-2"><div className="text-[10px] uppercase text-muted">To</div><div className="font-medium">{shipment.dropoff.contactName}</div><div>{shipment.dropoff.line1}</div><div>{shipment.dropoff.postcode} {shipment.dropoff.city}</div></div>
        <div className="mt-2 text-xs text-muted">{shipment.packages} pkg · {shipment.weightKg} kg{shipment.reference ? ` · ${shipment.reference}` : ""}</div>
      </div>
      <div className="mt-4 flex justify-end"><button className="btn-primary" onClick={() => window.print()}><Printer size={15} /> Print</button></div>
    </Modal>
  );
}
