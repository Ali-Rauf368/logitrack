import clsx from "clsx";
import { Route as RouteIcon, Truck } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { api, useAction, useApi } from "@/lib/api";
import { dateTime, duration, km, label, money, time } from "@/lib/format";
import { useSocketEvent } from "@/lib/socket";
import { AssignModal, driverNote, vehicleNote } from "@/components/assign";
import { COLORS, MapView, type Pin } from "@/components/map";
import { RouteLine, latLng } from "@/components/shipment";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, StatusBadge } from "@/components/ui";

export default function Dispatch() {
  const queue = useApi<{ shipments: any[] }>("/api/shipments?status=approved&limit=200");
  const problems = useApi<{ shipments: any[] }>("/api/shipments?status=on_hold,failed_attempt&limit=50");
  const offered = useApi<{ shipments: any[] }>("/api/shipments?status=assigned&limit=100");
  const drivers = useApi<{ drivers: any[] }>("/api/drivers", { refreshMs: 30_000 });
  const vehicles = useApi<{ vehicles: any[] }>("/api/fleet/vehicles", { refreshMs: 30_000 });
  const live = useApi<{ vehicles: any[] }>("/api/tracking/live");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignOne, setAssignOne] = useState<any>(null);
  const [planning, setPlanning] = useState(false);
  const [positions, setPositions] = useState<Record<string, any>>({});
  useSocketEvent("shipment:update", () => { void queue.reload(); void problems.reload(); void offered.reload(); });
  useSocketEvent("vehicle:location", (p) => p.vehicleId && setPositions((x) => ({ ...x, [p.vehicleId]: p })));

  const unassigned = (queue.data?.shipments ?? []).filter((s) => !s.driverId);
  const chosen = unassigned.filter((s) => selected.has(s._id));
  const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); setSelected(n); };
  const pins: Pin[] = useMemo(() => [
    ...unassigned.flatMap((s) => {
      const p = latLng(s.pickup.location), d = latLng(s.dropoff.location), on = selected.has(s._id);
      return [
        ...(p ? [{ id: `p${s._id}`, ...p, color: on ? COLORS.pickup : "#93c5fd", size: on ? 16 : 11, popup: <>Pickup {s.trackingCode}</>, onClick: () => toggle(s._id) }] : []),
        ...(d ? [{ id: `d${s._id}`, ...d, color: on ? COLORS.dropoff : "#fcd34d", size: on ? 16 : 11, popup: <>Drop-off {s.trackingCode}: {s.dropoff.city}</>, onClick: () => toggle(s._id) }] : []),
      ];
    }),
    ...(live.data?.vehicles ?? []).map((v) => { const p = positions[v.id] ?? v; return { id: `v${v.id}`, lat: p.lat, lng: p.lng, color: v.status === "in_use" ? COLORS.vehicle : COLORS.idle, size: 24, label: "🚚", popup: <>{v.plate}{v.driver ? ` · ${v.driver}` : ""}</> }; }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [unassigned, selected, live.data, positions]);

  return (
    <>
      <PageHeader title="Dispatch" subtitle="Assign approved shipments, or select several and plan an optimised route" actions={<button className="btn-primary" disabled={!chosen.length} onClick={() => setPlanning(true)}><RouteIcon size={16} /> Plan route ({chosen.length})</button>} />
      <div className="grid gap-4 xl:grid-cols-[minmax(320px,1fr)_1.4fr]">
        <div className="space-y-4">
          {Boolean(problems.data?.shipments.length) && (
            <Card title={<span className="text-warn">Needs attention ({problems.data!.shipments.length})</span>} pad={false}>
              <ul>{problems.data!.shipments.map((s) => (
                <li key={s._id} className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 last:border-0">
                  <div className="min-w-0"><Link to={`/shipments/${s._id}`} className="mono text-sm text-accent hover:underline">{s.trackingCode}</Link> <StatusBadge status={s.status} /><div className="truncate text-xs text-warn">{s.exception?.reason}</div></div>
                  <button className="btn-secondary btn-sm" onClick={() => setAssignOne(s)}>Reassign</button>
                </li>
              ))}</ul>
            </Card>
          )}
          <Card title={`To dispatch (${unassigned.length})`} pad={false} actions={unassigned.length > 0 && <button className="text-xs text-accent hover:underline" onClick={() => setSelected(selected.size ? new Set() : new Set(unassigned.map((s) => s._id)))}>{selected.size ? "Clear" : "Select all"}</button>}>
            <ul className="max-h-[480px] overflow-y-auto">
              {!unassigned.length && <li className="p-4 text-sm text-muted">Nothing waiting. New approvals appear here live.</li>}
              {unassigned.map((s) => (
                <li key={s._id} className={clsx("flex items-start gap-3 border-b border-line px-4 py-2.5 last:border-0", selected.has(s._id) && "bg-accent-soft/50")}>
                  <input type="checkbox" className="mt-1" checked={selected.has(s._id)} onChange={() => toggle(s._id)} aria-label={`Select ${s.trackingCode}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><Link to={`/shipments/${s._id}`} className="mono text-sm hover:underline">{s.trackingCode}</Link>{s.serviceLevel !== "standard" && <Badge tone={s.serviceLevel === "same_day" ? "bad" : "warn"}>{label(s.serviceLevel)}</Badge>}{s.originWarehouseId && <Badge>from stock</Badge>}{s.exception?.type && <Badge tone="warn">{label(s.exception.type)}</Badge>}</div>
                    <RouteLine from={s.pickup} to={s.dropoff} className="text-xs text-muted" />
                    <div className="text-xs text-muted">{s.weightKg} kg · due {dateTime(s.promisedBy)}</div>
                  </div>
                  <button className="btn-secondary btn-sm" onClick={() => setAssignOne(s)}>Assign</button>
                </li>
              ))}
            </ul>
          </Card>
          {Boolean(offered.data?.shipments.length) && (
            <Card title={`Waiting for driver to accept (${offered.data!.shipments.length})`} pad={false}>
              <ul className="max-h-48 overflow-y-auto">{offered.data!.shipments.map((s) => <li key={s._id} className="flex justify-between border-b border-line px-4 py-1.5 text-sm last:border-0"><Link to={`/shipments/${s._id}`} className="mono hover:underline">{s.trackingCode}</Link><span className="text-xs text-muted">{s.dropoff.city}</span></li>)}</ul>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <MapView height={420} pins={pins} fitOnce />
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="Drivers" pad={false}>
              <ul className="max-h-72 overflow-y-auto">{drivers.data?.drivers.map((d) => (
                <li key={d._id} className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-sm last:border-0">
                  <div className="min-w-0"><Link to={`/drivers/${d._id}`} className="hover:underline">{d.name}</Link><div className={clsx("text-xs", !d.licenceValid || d.status !== "active" ? "text-bad" : "text-muted")}>{driverNote(d)}</div></div>
                  <span className={clsx("h-2 w-2 shrink-0 rounded-full", d.onShift ? "bg-ok" : "bg-line")} title={d.onShift ? "On shift" : "Off shift"} />
                </li>
              ))}</ul>
            </Card>
            <Card title="Vehicles" pad={false}>
              <ul className="max-h-72 overflow-y-auto">{vehicles.data?.vehicles.map((v) => (
                <li key={v._id} className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 text-sm last:border-0">
                  <div className="min-w-0"><Link to={`/fleet/${v._id}`} className="mono hover:underline">{v.plate}</Link><div className={clsx("truncate text-xs", v.blocks.length ? "text-bad" : "text-muted")}>{vehicleNote(v)}</div></div>
                  <StatusBadge status={v.status} />
                </li>
              ))}</ul>
            </Card>
          </div>
        </div>
      </div>
      {assignOne && <AssignModal shipment={assignOne} open onClose={() => setAssignOne(null)} onDone={() => { void queue.reload(); void problems.reload(); void offered.reload(); }} />}
      {planning && <PlanModal shipments={chosen} drivers={drivers.data?.drivers ?? []} vehicles={vehicles.data?.vehicles ?? []} onClose={() => setPlanning(false)} onDone={() => { setSelected(new Set()); void queue.reload(); void offered.reload(); }} />}
    </>
  );
}

function PlanModal({ shipments, drivers, vehicles, onClose, onDone }: { shipments: any[]; drivers: any[]; vehicles: any[]; onClose: () => void; onDone: () => void }) {
  const warehouses = useApi<{ warehouses: any[] }>("/api/warehouses").data?.warehouses ?? [];
  const [driverId, setDriverId] = useState(""), [vehicleId, setVehicleId] = useState(""), [startWarehouseId, setStart] = useState("");
  const [departAt, setDepartAt] = useState(() => { const d = new Date(Date.now() + 30 * 60_000); d.setSeconds(0, 0); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); });
  const [returnToDepot, setReturn] = useState(true);
  const [plan, setPlan] = useState<any>(null);
  const [saved, setSaved] = useState<any>(null);
  const { busy, error, run } = useAction();
  const body = () => ({ driverId, vehicleId, shipmentIds: shipments.map((s) => s._id), departAt: new Date(departAt).toISOString(), startWarehouseId: startWarehouseId || undefined, returnToDepot });
  const load = shipments.reduce((s, x) => s + (x.weightKg ?? 0), 0);
  return (
    <Modal open wide title={`Plan a route for ${shipments.length} shipment${shipments.length === 1 ? "" : "s"} (${Math.round(load)} kg)`} onClose={onClose}>
      {saved ? (
        <div className="space-y-3 text-sm">
          <p className="text-ok">Route saved; {saved.assigned} shipments assigned to the driver, who has been notified.</p>
          {saved.warnings?.length > 0 && <p className="text-warn">Warnings: {saved.warnings.join("; ")}</p>}
          <div className="flex justify-end"><button className="btn-primary" onClick={() => { onDone(); onClose(); }}>Done</button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Driver"><select className="input" value={driverId} onChange={(e) => { setDriverId(e.target.value); setPlan(null); }}><option value="">Choose…</option>{drivers.map((d) => <option key={d._id} value={d._id} disabled={d.status !== "active" || !d.licenceValid}>{d.name} — {driverNote(d)}</option>)}</select></Field>
            <Field label="Vehicle"><select className="input" value={vehicleId} onChange={(e) => { setVehicleId(e.target.value); setPlan(null); }}><option value="">Choose…</option>{vehicles.map((v) => <option key={v._id} value={v._id} disabled={v.blocks.length > 0 || v.capacityKg < load}>{v.plate} — {vehicleNote(v)}</option>)}</select></Field>
            <Field label="Start depot"><select className="input" value={startWarehouseId} onChange={(e) => { setStart(e.target.value); setPlan(null); }}><option value="">Vehicle's home depot</option>{warehouses.map((w) => <option key={w._id} value={w._id}>{w.name}</option>)}</select></Field>
            <Field label="Departure"><input className="input" type="datetime-local" value={departAt} onChange={(e) => { setDepartAt(e.target.value); setPlan(null); }} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={returnToDepot} onChange={(e) => { setReturn(e.target.checked); setPlan(null); }} /> Return to depot at the end</label>
          <ErrorNote error={error} />
          {plan && (
            <>
              <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                <Mini label="Distance" value={km(plan.totalKm)} hint={plan.savingKm > 0 ? `${km(plan.savingKm)} shorter than booking order` : undefined} />
                <Mini label="Duration" value={duration(plan.totalMin)} hint={`incl. stops`} />
                <Mini label="Fuel" value={`${plan.fuelLiters} l`} hint={money(plan.fuelCost)} />
                <Mini label="Late stops" value={String(plan.lateStops)} hint={plan.distanceSource === "google" ? "traffic-aware" : "estimated times"} />
              </div>
              <MapView height={260} pins={[{ id: "s", ...plan.start, color: COLORS.depot, label: "D" }, ...plan.stops.filter((s: any) => s.kind !== "return_to_depot").map((s: any) => ({ id: `${s.sequence}`, ...s.location, color: s.kind === "pickup" ? COLORS.pickup : s.late ? COLORS.problem : COLORS.dropoff, label: String(s.sequence), size: 22 }))]} lines={[{ id: "r", points: [[plan.start.lat, plan.start.lng], ...plan.stops.map((s: any) => [s.location.lat, s.location.lng])] }]} />
              <ol className="max-h-56 space-y-1 overflow-y-auto text-sm">
                {plan.stops.map((s: any) => (
                  <li key={s.sequence} className="flex items-center justify-between gap-2 rounded px-2 py-1 odd:bg-raised/50">
                    <span><b>{s.sequence}.</b> {s.kind === "return_to_depot" ? "Back to depot" : `${s.kind === "pickup" ? "Pick up" : "Deliver"} ${s.trackingCode}`} <span className="text-muted">· {s.address}</span></span>
                    <span className={clsx("whitespace-nowrap text-xs", s.late ? "text-bad" : "text-muted")}>{time(s.plannedArrival)} · {km(s.legKm)}{s.late ? " · late" : ""}</span>
                  </li>
                ))}
              </ol>
              <p className="text-xs text-muted">Optimised with {plan.algorithm}.</p>
            </>
          )}
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={onClose}>Cancel</button>
            {!plan ? <button className="btn-primary" disabled={!driverId || !vehicleId || busy} onClick={() => run(() => api("/api/routes/preview", { json: body() }), setPlan)}><Truck size={15} /> Optimise</button>
              : <button className="btn-primary" disabled={busy} onClick={() => run(() => api("/api/routes", { json: body() }), setSaved)}>Save and assign</button>}
          </div>
        </div>
      )}
    </Modal>
  );
}

const Mini = ({ label: l, value, hint }: { label: string; value: string; hint?: string }) => <div className="rounded-lg bg-raised p-2"><div className="text-xs text-muted">{l}</div><div className="font-semibold">{value}</div>{hint && <div className="text-[11px] text-muted">{hint}</div>}</div>;
