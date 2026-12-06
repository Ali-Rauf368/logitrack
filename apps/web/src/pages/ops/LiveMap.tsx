import clsx from "clsx";
import { Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { ago, dateTime, label } from "@/lib/format";
import { useCan } from "@/lib/session";
import { useSocketEvent } from "@/lib/socket";
import { COLORS, MapView, type Pin, type Zone } from "@/components/map";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader } from "@/components/ui";

export default function LiveMap() {
  const live = useApi<{ vehicles: any[] }>("/api/tracking/live", { refreshMs: 60_000 });
  const fences = useApi<{ geofences: any[] }>("/api/tracking/geofences");
  const [pos, setPos] = useState<Record<string, any>>({});
  const [feed, setFeed] = useState<any[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const [trail, setTrail] = useState<[number, number][]>([]);
  const [adding, setAdding] = useState<{ lat: number; lng: number } | null>(null);
  const [placing, setPlacing] = useState(false);
  const can = useCan();
  useSocketEvent("vehicle:location", (p) => p.vehicleId && setPos((x) => ({ ...x, [p.vehicleId]: p })));
  useSocketEvent("geofence", (g) => setFeed((f) => [{ ...g, kind: "geofence" }, ...f].slice(0, 30)));
  useSocketEvent("shipment:update", (u) => setFeed((f) => [{ kind: "shipment", ...u.shipment, event: u.event }, ...f].slice(0, 30)));

  const vehicles = (live.data?.vehicles ?? []).map((v) => ({ ...v, ...(pos[v.id] ? { lat: pos[v.id].lat, lng: pos[v.id].lng, at: pos[v.id].at, speedKmh: pos[v.id].speedKmh } : {}) }));
  const pins: Pin[] = vehicles.filter((v) => v.lat).map((v) => ({ id: v.id, lat: v.lat, lng: v.lng, color: v.status === "in_use" ? COLORS.vehicle : v.status === "out_of_service" ? COLORS.problem : COLORS.idle, size: focus === v.id ? 30 : 24, label: "🚚", popup: <><b>{v.plate}</b>{v.driver ? ` · ${v.driver}` : ""}<br />{label(v.status)} · {ago(v.at)}{v.speedKmh ? ` · ${v.speedKmh} km/h` : ""}</>, onClick: () => showTrail(v.id) }));
  const zones: Zone[] = useMemo(() => (fences.data?.geofences ?? []).map((g) => ({ id: g._id, polygon: g.area.coordinates[0].map((c: number[]) => [c[1], c[0]] as [number, number]), color: g.kind === "restricted" ? "#b91c1c" : g.kind === "depot" ? "#475569" : "#6366f1", name: g.name })), [fences.data]);
  async function showTrail(id: string) {
    setFocus(id);
    const r = await api<{ points: any[] }>(`/api/tracking/vehicles/${id}/trail?hours=8`);
    setTrail(r.points.map((p) => [p.lat, p.lng]));
  }
  return (
    <>
      <PageHeader title="Live map" subtitle="Vehicle positions stream in over Socket.IO; click a vehicle for its last 8 hours" actions={can("geofences.manage") && <button className={placing ? "btn-primary" : "btn-secondary"} onClick={() => setPlacing(!placing)}><Plus size={15} /> {placing ? "Click the map…" : "Geofence"}</button>} />
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <MapView height="calc(100vh - 190px)" pins={pins} zones={zones} lines={trail.length > 1 ? [{ id: "t", points: trail, color: COLORS.vehicle }] : []} fitOnce onClick={placing ? (lat, lng) => { setAdding({ lat, lng }); setPlacing(false); } : undefined} />
        <div className="space-y-4">
          <Card title={`Vehicles (${vehicles.length})`} pad={false}>
            <ul className="max-h-72 overflow-y-auto">{vehicles.map((v) => (
              <li key={v.id}><button className={clsx("flex w-full items-center justify-between gap-2 border-b border-line px-4 py-2 text-left text-sm last:border-0 hover:bg-raised", focus === v.id && "bg-accent-soft/50")} onClick={() => showTrail(v.id)}>
                <span><span className="mono">{v.plate}</span><span className="block text-xs text-muted">{v.driver ?? "No driver"} · {ago(v.at)}</span></span>
                <span className="text-right text-xs">{v.shipments.length ? `${v.shipments.length} on board` : label(v.status)}</span>
              </button></li>
            ))}</ul>
          </Card>
          <Card title="Live feed" pad={false}>
            <ul className="max-h-[340px] overflow-y-auto text-sm">
              {!feed.length && <li className="p-4 text-muted">Waiting for events…</li>}
              {feed.map((f, i) => (
                <li key={i} className="border-b border-line px-4 py-2 last:border-0">
                  {f.kind === "geofence" ? <><Badge tone={f.kind === "restricted" ? "bad" : "info"}>geofence</Badge> {f.plate} {f.transition} <b>{f.name}</b></>
                    : <><Link className="mono text-accent hover:underline" to={`/shipments/${f.id}`}>{f.trackingCode}</Link> {f.event?.type === "status" || f.event?.type === "exception" ? <>→ {label(f.event.to)}</> : label(f.event?.type)}{f.event?.reason ? <span className="text-muted"> · {f.event.reason}</span> : null}</>}
                  <div className="text-[11px] text-subtle">{dateTime(f.at ?? f.event?.at)}</div>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Geofences" pad={false}>
            <ul className="max-h-56 overflow-y-auto">{fences.data?.geofences.map((g) => (
              <li key={g._id} className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-sm last:border-0">
                <span>{g.name}<span className="block text-xs text-muted">{label(g.kind)}{g.alertOnEnter ? " · alert on enter" : ""}{g.alertOnExit ? " · on exit" : ""}</span></span>
                {can("geofences.manage") && <button className="btn-ghost p-1.5" aria-label="Delete" onClick={async () => { if (confirm(`Delete ${g.name}?`)) { await api(`/api/tracking/geofences/${g._id}`, { method: "DELETE" }); void fences.reload(); } }}><Trash2 size={14} /></button>}
              </li>
            ))}</ul>
          </Card>
        </div>
      </div>
      {adding && <GeofenceModal center={adding} onClose={() => setAdding(null)} onDone={() => void fences.reload()} />}
    </>
  );
}

function GeofenceModal({ center, onClose, onDone }: { center: { lat: number; lng: number }; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", kind: "customer_site", radiusM: 500, alertOnEnter: true, alertOnExit: false });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="New geofence" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/tracking/geofences", { json: { ...f, center } }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="customer_site">Customer site</option><option value="depot">Depot</option><option value="zone">Zone</option><option value="restricted">Restricted</option></select></Field>
          <Field label="Radius (m)"><input className="input" type="number" min={50} max={50000} value={f.radiusM} onChange={(e) => setF({ ...f, radiusM: Number(e.target.value) })} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.alertOnEnter} onChange={(e) => setF({ ...f, alertOnEnter: e.target.checked })} /> Alert dispatch when a vehicle enters</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.alertOnExit} onChange={(e) => setF({ ...f, alertOnExit: e.target.checked })} /> Alert when a vehicle leaves</label>
        <p className="mono text-xs text-muted">Center {center.lat.toFixed(5)}, {center.lng.toFixed(5)}</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}
