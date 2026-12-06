import clsx from "clsx";
import { AlertTriangle, ArrowLeft, Camera, CloudOff, LogOut, MapPin, Navigation, Phone, Receipt, RefreshCw, Truck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router";
import { logout, useApi } from "@/lib/api";
import { date, dateTime, label, money, time } from "@/lib/format";
import { enqueue, flush, onConflict, onOutboxChange, pending, type OutboxItem } from "@/lib/outbox";
import { useSession } from "@/lib/session";
import { useSocketEvent } from "@/lib/socket";
import { COLORS, MapView } from "@/components/map";
import { ACTION_UI, addressLine, latLng, Timeline } from "@/components/shipment";
import { Badge, ErrorNote, Field, Modal, StatusBadge } from "@/components/ui";

/** The driver app is a mobile-first PWA. Every action goes through the IndexedDB outbox, so it works with no signal. */
export default function DriverApp() {
  const today = useApi<any>("/api/me/today", { refreshMs: 60_000 });
  const [queue, setQueue] = useState<OutboxItem[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const refresh = useCallback(() => { void pending().then(setQueue); }, []);
  useEffect(() => {
    refresh();
    const offs = [onOutboxChange(() => { refresh(); void today.reload(); }), onConflict((r) => setConflicts((c) => [...c, `${label(String(r.item.action ?? r.item.type))}: ${r.error}`]))];
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { offs.forEach((o) => o()); window.removeEventListener("online", on); window.removeEventListener("offline", off); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useSocketEvent("notification", () => void today.reload());
  useGpsSharing(today.data?.shift?.status === "active");

  return (
    <div className="mx-auto min-h-screen max-w-lg bg-canvas pb-20">
      <TopBar online={online} queued={queue.length} />
      {conflicts.length > 0 && <div className="mx-3 mt-3 rounded-lg bg-red-50 p-3 text-sm text-bad"><b>Some offline actions were refused:</b><ul className="mt-1 list-disc pl-4">{conflicts.map((c, i) => <li key={i}>{c}</li>)}</ul><button className="mt-1 text-xs underline" onClick={() => setConflicts([])}>Dismiss</button></div>}
      <Routes>
        <Route index element={<Today data={today.data} queue={queue} reload={today.reload} />} />
        <Route path="shipments/:id" element={<ShipmentScreen today={today.data} queue={queue} />} />
        <Route path="expenses" element={<ExpensesScreen today={today.data} />} />
      </Routes>
    </div>
  );
}

function TopBar({ online, queued }: { online: boolean; queued: number }) {
  const user = useSession().session?.user;
  const nav = useNavigate();
  return (
    <header className="sticky top-0 z-20 flex items-center justify-between bg-ink px-4 py-3 text-white">
      <Link to="/driver" className="flex items-center gap-2 font-semibold"><Truck size={18} /> {user?.name}</Link>
      <div className="flex items-center gap-2 text-xs">
        {!online && <span className="flex items-center gap-1 rounded bg-amber-500 px-2 py-0.5 text-ink"><CloudOff size={12} /> offline</span>}
        {queued > 0 && <button onClick={() => void flush()} className="flex items-center gap-1 rounded bg-white/15 px-2 py-0.5"><RefreshCw size={12} /> {queued} to sync</button>}
        <button aria-label="Sign out" onClick={async () => { await logout(); nav("/login"); }}><LogOut size={16} /></button>
      </div>
    </header>
  );
}

/** While the shift is active, positions are batched every 15 s through the outbox (so gaps are filled after a dead zone). */
function useGpsSharing(active: boolean) {
  const buf = useRef<any[]>([]);
  useEffect(() => {
    if (!active || !navigator.geolocation) return;
    const watch = navigator.geolocation.watchPosition((p) => buf.current.push({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy, speedKmh: p.coords.speed != null ? Math.max(0, p.coords.speed * 3.6) : undefined, heading: p.coords.heading ?? undefined, recordedAt: new Date(p.timestamp).toISOString() }), undefined, { enableHighAccuracy: true, maximumAge: 10_000 });
    const t = setInterval(() => { if (buf.current.length) { const points = buf.current.splice(0); void enqueue({ type: "locations", points }); } }, 15_000);
    return () => { navigator.geolocation.clearWatch(watch); clearInterval(t); };
  }, [active]);
}

function lastPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { timeout: 4000, maximumAge: 60_000 });
  });
}

function Today({ data, queue, reload }: { data: any; queue: OutboxItem[]; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [breakdown, setBreakdown] = useState(false);
  if (!data) return <p className="p-6 text-center text-muted">Loading your day…</p>;
  const shift = data.shift;
  const clock = async (step: string) => {
    setBusy(true); setErr(null);
    try { const { api } = await import("@/lib/api"); await api(`/api/me/shift/${step}`, { json: {} }); reload(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 p-3">
      <section className="card p-4">
        <div className="flex items-center justify-between">
          <div><div className="text-xs text-muted">Shift</div>{shift ? <div className="font-medium">{time(shift.start)}–{time(shift.end)} <Badge tone={shift.status === "active" ? "ok" : "neutral"}>{shift.status === "active" ? "on shift · sharing GPS" : "planned"}</Badge></div> : <div className="text-muted">No shift planned</div>}</div>
          {shift?.status === "planned" && <button className="btn-ok" disabled={busy} onClick={() => clock("clock-in")}>Clock in</button>}
          {shift?.status === "active" && <button className="btn-secondary" disabled={busy || !navigator.onLine} onClick={() => clock("clock-out")}>Clock out</button>}
        </div>
        {data.vehicle && <div className="mt-3 flex items-center justify-between border-t border-line pt-3 text-sm"><span><span className="mono font-medium">{data.vehicle.plate}</span> <span className="text-muted">{data.vehicle.make} {data.vehicle.model}</span></span><button className="flex items-center gap-1 text-bad" onClick={() => setBreakdown(true)}><AlertTriangle size={14} /> Breakdown</button></div>}
        <ErrorNote error={err} />
      </section>
      <div className="flex items-center justify-between px-1"><h2 className="font-semibold">Stops ({data.shipments.length})</h2><Link to="/driver/expenses" className="flex items-center gap-1 text-sm text-accent"><Receipt size={14} /> Expenses</Link></div>
      {!data.shipments.length && <p className="card p-6 text-center text-sm text-muted">Nothing assigned right now.</p>}
      {data.shipments.map((s: any, i: number) => {
        const stop = data.stops.find((x: any) => x.shipmentId === s._id && x.kind === "delivery");
        const q = queue.filter((x) => x.shipmentId === s._id).length;
        return (
          <Link key={s._id} to={`/driver/shipments/${s._id}`} className="card block p-4 active:bg-raised">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-xs font-bold text-white">{stop?.sequence ?? i + 1}</span><span className="font-medium">{s.dropoff.contactName}</span></div>
                <div className="mt-1 text-sm text-muted">{addressLine(s.dropoff)}</div>
                <div className="mt-1 text-xs text-subtle"><span className="mono">{s.trackingCode}</span> · {s.weightKg} kg{s.eta ? ` · ETA ${time(s.eta)}` : ""}</div>
              </div>
              <div className="text-right"><StatusBadge status={s.status} delayed={s.delayed} />{q > 0 && <div className="mt-1 text-[11px] text-warn">{q} pending sync</div>}</div>
            </div>
          </Link>
        );
      })}
      {breakdown && data.vehicle && <BreakdownModal vehicleId={data.vehicle._id} onClose={() => setBreakdown(false)} />}
    </div>
  );
}

function BreakdownModal({ vehicleId, onClose }: { vehicleId: string; onClose: () => void }) {
  const [description, setDescription] = useState("");
  return (
    <Modal open title="Report breakdown" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await enqueue({ type: "breakdown", vehicleId, description, location: await lastPosition() }); onClose(); }}>
        <p className="text-sm text-muted">Dispatch is alerted immediately and your shipments are put on hold for reassignment.</p>
        <Field label="What happened?"><textarea className="input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} required minLength={3} /></Field>
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-danger">Report</button></div>
      </form>
    </Modal>
  );
}

const DRIVER_ACTIONS = ["accept", "decline", "pickup", "depart", "out_for_delivery", "fail_attempt", "hold", "returned", "damaged"];

function ShipmentScreen({ today, queue }: { today: any; queue: OutboxItem[] }) {
  const { id } = useParams();
  const nav = useNavigate();
  const cached = today?.shipments.find((s: any) => s._id === id);
  const fresh = useApi<any>(navigator.onLine ? `/api/me/shipments/${id}` : null);
  const s = fresh.data ?? cached;
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [pod, setPod] = useState(false);
  useEffect(() => { void fresh.reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [queue.length]);
  if (!s) return <p className="p-6 text-center text-muted">Shipment not in today's list.</p>;
  const queued = queue.filter((q) => q.shipmentId === id);
  const act = async (action: string, r?: string) => {
    await enqueue({ type: "status", shipmentId: id, action, reason: r || undefined, at: new Date().toISOString(), location: await lastPosition() });
    setAsking(null); setReason("");
    if (action === "decline") nav("/driver");
  };
  const actions = (s.actions as string[]).filter((a) => DRIVER_ACTIONS.includes(a));
  const dest = latLng(s.dropoff.location), origin = latLng(s.pickup.location);
  return (
    <div className="space-y-3 p-3">
      <Link to="/driver" className="flex items-center gap-1 text-sm text-muted"><ArrowLeft size={14} /> All stops</Link>
      <section className="card p-4">
        <div className="flex items-center justify-between"><span className="mono text-sm">{s.trackingCode}</span><StatusBadge status={s.status} delayed={s.delayed} /></div>
        {queued.length > 0 && <p className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-warn">{queued.length} action(s) saved on this phone, waiting to sync: {queued.map((q) => label(String(q.action ?? q.type))).join(", ")}</p>}
        <div className="mt-3 grid gap-3 text-sm">
          <div><div className="text-xs text-muted">Pickup</div>{s.pickup.contactName} · {addressLine(s.pickup)}</div>
          <div><div className="text-xs text-muted">Deliver to</div><b>{s.dropoff.contactName}</b><br />{addressLine(s.dropoff)}{s.dropoff.notes && <div className="text-xs text-warn">{s.dropoff.notes}</div>}</div>
          {s.dropoff.contactPhone && <a href={`tel:${s.dropoff.contactPhone}`} className="flex items-center gap-1 text-accent"><Phone size={14} /> {s.dropoff.contactPhone}</a>}
          <div className="text-xs text-muted">{s.items.map((i: any) => `${i.quantity}× ${i.description}`).join(", ")} · {s.weightKg} kg{s.codAmount ? <b className="text-ink"> · collect {money(s.codAmount)}</b> : null}</div>
        </div>
        {dest && <a className="btn-secondary mt-3 w-full justify-center" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${dest.lat},${dest.lng}`}><Navigation size={15} /> Navigate</a>}
      </section>
      {dest && origin && <MapView height={200} pins={[{ id: "o", ...origin, color: COLORS.pickup, label: "P" }, { id: "d", ...dest, color: COLORS.dropoff, label: "D" }]} />}
      <section className="space-y-2">
        {s.actions.includes("deliver") && <button className="btn-ok w-full justify-center py-3 text-base" onClick={() => setPod(true)}><MapPin size={16} /> Deliver with proof</button>}
        {actions.map((a) => <button key={a} className={clsx(ACTION_UI[a]?.style ?? "btn-secondary", "w-full justify-center py-3")} onClick={() => (ACTION_UI[a]?.reason ? setAsking(a) : void act(a))}>{ACTION_UI[a]?.label ?? label(a)}</button>)}
      </section>
      <section className="card p-4"><h3 className="mb-3 text-sm font-semibold">History</h3><Timeline events={s.events} /></section>
      {asking && <Modal open title={ACTION_UI[asking]?.label ?? label(asking)} onClose={() => setAsking(null)}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void act(asking, reason); }}>
          <Field label={ACTION_UI[asking]?.prompt ?? "Reason"}><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Back</button><button className="btn-primary">Confirm</button></div>
        </form>
      </Modal>}
      {pod && <PodModal shipment={s} onClose={() => setPod(false)} onDone={() => { setPod(false); nav("/driver"); }} />}
    </div>
  );
}

function PodModal({ shipment, onClose, onDone }: { shipment: any; onClose: () => void; onDone: () => void }) {
  const [recipientName, setName] = useState(shipment.dropoff.contactName ?? "");
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [signed, setSigned] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const c = canvas.current!; const ctx = c.getContext("2d")!;
    c.width = c.offsetWidth * 2; c.height = c.offsetHeight * 2; ctx.scale(2, 2); ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.strokeStyle = "#0f172a";
    let drawing = false;
    const pos = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
    const down = (e: PointerEvent) => { drawing = true; c.setPointerCapture(e.pointerId); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); };
    const move = (e: PointerEvent) => { if (!drawing) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); setSigned(true); };
    const up = () => { drawing = false; };
    c.addEventListener("pointerdown", down); c.addEventListener("pointermove", move); c.addEventListener("pointerup", up);
    return () => { c.removeEventListener("pointerdown", down); c.removeEventListener("pointermove", move); c.removeEventListener("pointerup", up); };
  }, []);
  const clear = () => { const c = canvas.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setSigned(false); };
  const takePhoto = (f: File) => {
    // Downscale to keep the queued payload small enough for slow connections.
    const img = new Image(); img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = img.width * k; c.height = img.height * k; c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      setPhoto(c.toDataURL("image/jpeg", 0.75)); URL.revokeObjectURL(img.src);
    }; img.src = URL.createObjectURL(f);
  };
  return (
    <Modal open title="Proof of delivery" onClose={onClose}>
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault();
        if (!signed && !photo) return setErr("Get a signature or take a photo of the goods at the door.");
        await enqueue({ type: "deliver", shipmentId: shipment._id, pod: { recipientName, notes: notes || undefined, signature: signed ? canvas.current!.toDataURL("image/png") : undefined, photo: photo ?? undefined, location: await lastPosition(), at: new Date().toISOString() } });
        onDone();
      }}>
        <Field label="Received by"><input className="input" value={recipientName} onChange={(e) => setName(e.target.value)} required /></Field>
        <div><div className="mb-1 flex justify-between text-xs"><span className="label">Signature</span><button type="button" className="text-accent" onClick={clear}>Clear</button></div><canvas ref={canvas} className="h-40 w-full touch-none rounded-lg border border-line bg-white" /></div>
        <label className="btn-secondary w-full cursor-pointer justify-center"><Camera size={15} /> {photo ? "Retake photo" : "Photo of delivery"}<input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => e.target.files?.[0] && takePhoto(e.target.files[0])} /></label>
        {photo && <img src={photo} alt="delivery" className="max-h-40 w-full rounded-lg object-cover" />}
        <Field label="Notes"><input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Left with neighbour at no. 12…" /></Field>
        <p className="text-xs text-muted">Your GPS position is recorded with the proof. Deliveries far from the address are flagged for review.</p>
        <ErrorNote error={err} />
        <button className="btn-ok w-full justify-center py-3">Confirm delivery</button>
      </form>
    </Modal>
  );
}

function ExpensesScreen({ today }: { today: any }) {
  const { data, reload } = useApi<{ expenses: any[] }>("/api/me/expenses");
  const [f, setF] = useState({ category: "toll", amount: "", description: "" });
  const [receipt, setReceipt] = useState<string | null>(null);
  useEffect(() => onOutboxChange(() => void reload()), [reload]);
  return (
    <div className="space-y-3 p-3">
      <Link to="/driver" className="flex items-center gap-1 text-sm text-muted"><ArrowLeft size={14} /> Back</Link>
      <form className="card space-y-3 p-4" onSubmit={async (e) => {
        e.preventDefault();
        await enqueue({ type: "expense", category: f.category, amount: Number(f.amount), description: f.description || undefined, vehicleId: today?.vehicle?._id, receipt: receipt ?? undefined, at: new Date().toISOString() });
        setF({ ...f, amount: "", description: "" }); setReceipt(null);
      }}>
        <h2 className="font-semibold">New expense</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category"><select className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{["fuel", "toll", "parking", "meals", "lodging", "repairs", "other"].map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
          <Field label="Amount (€)"><input className="input" type="number" step="0.01" min="0.01" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
        </div>
        <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <label className="btn-secondary w-full cursor-pointer justify-center"><Camera size={15} /> {receipt ? "Receipt attached ✓" : "Photo of receipt"}<input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (!file) return; const r = new FileReader(); r.onload = () => setReceipt(String(r.result)); r.readAsDataURL(file); }} /></label>
        <button className="btn-primary w-full justify-center">Submit</button>
      </form>
      <section className="card divide-y divide-line">{data?.expenses.map((e) => <div key={e._id} className="flex justify-between p-3 text-sm"><span>{label(e.category)} <span className="text-muted">{e.description}</span><div className="text-xs text-subtle">{date(e.incurredAt)}</div></span><span className="text-right">{money(e.amount)}<div><Badge tone={e.status === "rejected" ? "bad" : e.status === "submitted" ? "warn" : "ok"}>{e.status}</Badge></div></span></div>)}</section>
      <p className="text-center text-xs text-subtle">Updated {dateTime(new Date())}</p>
    </div>
  );
}
