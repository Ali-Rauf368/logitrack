import clsx from "clsx";
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, Flag, MapPin, Navigation, Package, Receipt, Truck, UserCheck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, useAction } from "@/lib/api";
import { dateTime, label } from "@/lib/format";
import { ErrorNote, Field, Modal } from "./ui";
import { MapView } from "./map";

export interface Address { line1: string; city: string; postcode?: string; country?: string; location: { lat: number; lng: number } | { type: string; coordinates: number[] }; contactName?: string; contactPhone?: string; notes?: string }
export const latLng = (a: any): { lat: number; lng: number } | null => !a ? null : a.coordinates ? { lat: a.coordinates[1], lng: a.coordinates[0] } : a.lat != null ? a : a.location ? latLng(a.location) : null;
export const addressLine = (a?: Partial<Address> | null) => (a ? [a.line1, [a.postcode, a.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "—");

const EVENT_ICON: Record<string, ReactNode> = { status: <ArrowRight size={14} />, exception: <AlertTriangle size={14} />, address_change: <MapPin size={14} />, delay: <Clock size={14} />, arrival: <Navigation size={14} />, geofence: <Flag size={14} />, assignment: <UserCheck size={14} />, note: <Package size={14} />, payment: <Receipt size={14} /> };

export function Timeline({ events }: { events: any[] }) {
  return (
    <ol className="relative space-y-4 border-l border-line pl-5">
      {events.map((e) => {
        const bad = e.type === "exception" || e.type === "delay";
        return (
          <li key={e._id} className="relative">
            <span className={clsx("absolute -left-[29px] grid h-6 w-6 place-items-center rounded-full border-2 border-surface", bad ? "bg-amber-100 text-warn" : e.to === "delivered" ? "bg-green-100 text-ok" : "bg-raised text-muted")}>{e.to === "delivered" ? <CheckCircle2 size={14} /> : EVENT_ICON[e.type]}</span>
            <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-medium">{eventTitle(e)}</span>
              <span className="text-xs text-muted">{dateTime(e.at)}{e.actor?.name ? ` · ${e.actor.name}` : ""}{e.actor?.role && e.actor.role !== "system" && e.actor.name !== "LogiTrack team" ? ` (${label(e.actor.role)})` : ""}</span>
            </div>
            {e.reason && <p className={clsx("mt-0.5 text-sm", bad ? "text-warn" : "text-muted")}>{e.reason}</p>}
            {e.type === "address_change" && e.data && <p className="mt-0.5 text-xs text-muted">{e.data.old?.line1}, {e.data.old?.city} → {e.data.new?.line1}, {e.data.new?.city} · price {e.data.priceDifference >= 0 ? "+" : ""}{e.data.priceDifference} EUR</p>}
            {e.data?.deviceTime && <p className="text-xs text-subtle">Recorded offline at {dateTime(e.data.deviceTime)}</p>}
          </li>
        );
      })}
    </ol>
  );
}

function eventTitle(e: any) {
  if (e.type === "status" || e.type === "exception") return e.from && e.from !== e.to ? `${label(e.from)} → ${label(e.to)}` : label(e.to);
  return { address_change: "Delivery address changed", delay: "Delayed", arrival: "Driver arriving", geofence: "Geofence", assignment: "Reassigned", note: "Note", payment: "Billing", eta: "ETA updated" }[e.type as string] ?? label(e.type);
}

/** Actions with their button style, label and whether they ask for a reason. */
export const ACTION_UI: Record<string, { label: string; style: string; reason?: boolean; prompt?: string }> = {
  approve: { label: "Approve booking", style: "btn-ok" },
  reject: { label: "Reject", style: "btn-danger", reason: true, prompt: "Why is the booking rejected? The customer sees this." },
  cancel: { label: "Cancel shipment", style: "btn-secondary", reason: true, prompt: "Why is it cancelled?" },
  accept: { label: "Accept assignment", style: "btn-ok" },
  decline: { label: "Cancel assignment", style: "btn-secondary", reason: true, prompt: "Why can't this assignment be done? Dispatch will reassign it." },
  pickup: { label: "Confirm pickup", style: "btn-primary" },
  depart: { label: "Start transit", style: "btn-primary" },
  out_for_delivery: { label: "Out for delivery", style: "btn-primary" },
  fail_attempt: { label: "Delivery failed", style: "btn-secondary", reason: true, prompt: "What happened? (e.g. recipient not at home)" },
  reschedule: { label: "Reschedule delivery", style: "btn-primary" },
  hold: { label: "Put on hold", style: "btn-secondary", reason: true, prompt: "Why is the shipment on hold?" },
  resume: { label: "Resume", style: "btn-primary" },
  return: { label: "Return to sender", style: "btn-secondary", reason: true, prompt: "Why is it being returned?" },
  returned: { label: "Mark returned", style: "btn-secondary" },
  damaged: { label: "Report total damage", style: "btn-danger", reason: true, prompt: "Describe the damage" },
  lost: { label: "Mark lost", style: "btn-danger", reason: true, prompt: "What do we know? Any invoice will be credited." },
};

export function ActionButtons({ shipment, onDone, exclude = [] }: { shipment: any; onDone: (s: any) => void; exclude?: string[] }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const { busy, error, run, setError } = useAction();
  const actions: string[] = (shipment.actions ?? []).filter((a: string) => a !== "deliver" && !exclude.includes(a));
  if (!actions.length) return null;
  const perform = (a: string, r?: string) => run(() => api(`/api/shipments/${shipment._id}/actions/${a}`, { json: { reason: r } }), (s) => { setAsking(null); setReason(""); onDone(s); });
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => {
          const ui = ACTION_UI[a] ?? { label: label(a), style: "btn-secondary" };
          return <button key={a} className={clsx(ui.style, "btn-sm")} disabled={busy} onClick={() => (ui.reason ? (setError(null), setAsking(a)) : perform(a))}>{ui.label}</button>;
        })}
      </div>
      {!asking && <div className="mt-2"><ErrorNote error={error} /></div>}
      <Modal open={Boolean(asking)} title={asking ? ACTION_UI[asking]?.label ?? label(asking) : ""} onClose={() => setAsking(null)}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (asking) void perform(asking, reason); }}>
          <Field label={ACTION_UI[asking ?? ""]?.prompt ?? "Reason"}><textarea className="input min-h-[90px]" value={reason} onChange={(e) => setReason(e.target.value)} required autoFocus /></Field>
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Back</button><button className="btn-primary" disabled={busy}>Confirm</button></div>
        </form>
      </Modal>
    </>
  );
}

/** Address fields with a small map: click the map to set the exact delivery point. */
export function AddressFields({ value, onChange, title }: { value: any; onChange: (a: any) => void; title?: string }) {
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  const loc = value.location;
  return (
    <fieldset className="space-y-3">
      {title && <legend className="mb-1 text-sm font-semibold">{title}</legend>}
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1.2fr]">
        <Field label="Street and number"><input className="input" value={value.line1 ?? ""} onChange={set("line1")} required /></Field>
        <Field label="Postcode"><input className="input" value={value.postcode ?? ""} onChange={set("postcode")} /></Field>
        <Field label="City"><input className="input" value={value.city ?? ""} onChange={set("city")} required /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Contact name"><input className="input" value={value.contactName ?? ""} onChange={set("contactName")} /></Field>
        <Field label="Contact phone"><input className="input" value={value.contactPhone ?? ""} onChange={set("contactPhone")} /></Field>
      </div>
      <div>
        <span className="label">Exact location: click the map {loc ? <span className="mono text-subtle">({loc.lat.toFixed(5)}, {loc.lng.toFixed(5)})</span> : <span className="text-warn">(required)</span>}</span>
        <MapView height={200} pins={loc ? [{ id: "p", lat: loc.lat, lng: loc.lng, color: "#b45309" }] : []} fit={Boolean(loc)} fitOnce onClick={(lat, lng) => onChange({ ...value, location: { lat, lng } })} />
      </div>
    </fieldset>
  );
}

export function RouteLine({ from, to, className }: { from?: any; to?: any; className?: string }) {
  return <div className={clsx("flex items-center gap-1.5 text-sm", className)}><span className="truncate">{from?.city ?? "—"}</span><Truck size={13} className="shrink-0 text-subtle" /><span className="truncate">{to?.city ?? "—"}</span></div>;
}
