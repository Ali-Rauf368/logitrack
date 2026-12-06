import clsx from "clsx";
import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { blobUrl } from "@/lib/api";
import { label } from "@/lib/format";

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, pad = true, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean; className?: string }) {
  return (
    <section className={clsx("card", className)}>
      {(title || actions) && <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3"><h2 className="text-sm font-semibold">{title}</h2>{actions}</header>}
      <div className={pad ? "card-pad" : ""}>{children}</div>
    </section>
  );
}

const TONES = {
  neutral: "bg-raised text-muted", accent: "bg-accent-soft text-accent-strong", ok: "bg-green-50 text-ok", warn: "bg-amber-50 text-warn",
  bad: "bg-red-50 text-bad", info: "bg-blue-50 text-info", subtle: "bg-transparent text-subtle border border-line",
} as const;
export type Tone = keyof typeof TONES;
export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: Tone; className?: string }) {
  return <span className={clsx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", TONES[tone], className)}>{children}</span>;
}

export const STATUS_TONE: Record<string, Tone> = {
  requested: "info", approved: "accent", rejected: "bad", assigned: "accent", accepted: "accent", picked_up: "info", in_transit: "info",
  on_hold: "warn", out_for_delivery: "info", failed_attempt: "warn", delivered: "ok", returning: "warn", returned: "neutral", cancelled: "neutral", damaged: "bad", lost: "bad",
  issued: "info", partially_paid: "warn", paid: "ok", void: "neutral", pending: "info", processing: "info", succeeded: "ok", failed: "bad", submitted: "info", reimbursed: "ok",
  available: "ok", in_use: "info", maintenance: "warn", out_of_service: "bad", retired: "neutral", scheduled: "info", in_progress: "warn", completed: "ok",
  active: "ok", on_leave: "warn", suspended: "bad", terminated: "neutral", planned: "info", missed: "bad", offered: "info", declined: "bad", reassigned: "neutral", delivered_webhook: "ok",
};
export function StatusBadge({ status, delayed }: { status: string; delayed?: boolean }) {
  return <span className="inline-flex gap-1"><Badge tone={STATUS_TONE[status] ?? "neutral"}>{label(status)}</Badge>{delayed && <Badge tone="warn">Delayed</Badge>}</span>;
}

export function Stat({ label: l, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "ok" | "warn" | "bad" }) {
  return (
    <div className="card card-pad">
      <div className="text-xs font-medium text-muted">{l}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      {hint && <div className={clsx("mt-1 text-xs", tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-muted")}>{hint}</div>}
    </div>
  );
}

export interface Column<T> { key: string; label: ReactNode; render?: (row: T) => ReactNode; align?: "right" | "center"; className?: string }
export function Table<T extends { _id?: string; id?: string }>({ rows, columns, onRow, empty = "Nothing here yet.", dense }: { rows: T[] | null | undefined; columns: Column<T>[]; onRow?: (r: T) => void; empty?: ReactNode; dense?: boolean }) {
  if (!rows) return <div className="p-6 text-center text-sm text-muted">Loading…</div>;
  if (!rows.length) return <div className="p-6 text-center text-sm text-muted">{empty}</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-line text-left text-xs text-muted">{columns.map((c) => <th key={c.key} className={clsx("px-4 py-2.5 font-medium", c.align === "right" && "text-right", c.align === "center" && "text-center")}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r._id ?? r.id ?? i} className={clsx("table-row", onRow && "cursor-pointer hover:bg-raised/60")} onClick={onRow ? () => onRow(r) : undefined}>
              {columns.map((c) => <td key={c.key} className={clsx("px-4", dense ? "py-1.5" : "py-2.5", c.align === "right" && "text-right tabular-nums", c.align === "center" && "text-center", c.className)}>{c.render ? c.render(r) : String((r as any)[c.key] ?? "—")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Modal({ open, title, onClose, children, wide }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const f = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal className={clsx("max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-xl sm:rounded-2xl", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <div className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">{title}</h2><button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label: l, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return <label className="block"><span className="label">{l}</span>{children}{hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}</label>;
}

export function ErrorNote({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-bad">{error}</p>;
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: ReactNode }[] }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => <button key={t.id} onClick={() => onChange(t.id)} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium", value === t.id ? "border-accent text-accent-strong" : "border-transparent text-muted hover:text-ink")}>{t.label}</button>)}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted">{icon}<div className="font-medium text-ink">{title}</div>{children}</div>;
}

/** Images behind auth (POD photos, signatures, documents). */
export function AuthImage({ fileKey, alt, className }: { fileKey: string; alt: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    blobUrl(`/api/system/files/${fileKey}`).then((u) => { url = u; setSrc(u); }).catch(() => setSrc(null));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [fileKey]);
  return src ? <img src={src} alt={alt} className={className} /> : <div className={clsx("grid place-items-center bg-raised text-xs text-muted", className)}>{alt}</div>;
}

export function Spinner() {
  return <div className="flex h-full min-h-[40vh] items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-line border-t-accent" /></div>;
}
