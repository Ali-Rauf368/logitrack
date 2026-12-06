import { Copy, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, useAction, useApi } from "@/lib/api";
import { ago, dateTime, label } from "@/lib/format";
import { useCan, useSession } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs } from "@/components/ui";

type Tab = "company" | "members" | "roles" | "webhooks" | "audit" | "jobs" | "account";

export default function Settings() {
  const can = useCan();
  const tabs = ([
    can("company.settings") && { id: "company", label: "Company" },
    can("members.manage") && { id: "members", label: "Members" },
    (can("roles.manage") || can("members.manage")) && { id: "roles", label: "Roles" },
    can("webhooks.manage") && { id: "webhooks", label: "Webhooks" },
    can("audit.read") && { id: "audit", label: "Audit log" },
    can("company.settings") && { id: "jobs", label: "Jobs" },
    { id: "account", label: "My account" },
  ].filter(Boolean)) as { id: Tab; label: string }[];
  const [tab, setTab] = useState<Tab>(tabs[0].id);
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      <div className="mt-4">
        {tab === "company" && <CompanyTab />}
        {tab === "members" && <MembersTab />}
        {tab === "roles" && <RolesTab />}
        {tab === "webhooks" && <WebhooksTab base="/api/system" />}
        {tab === "audit" && <AuditTab />}
        {tab === "jobs" && <JobsTab />}
        {tab === "account" && <AccountTab />}
      </div>
    </>
  );
}

const TARIFF_LABELS: Record<string, string> = { baseFee: "Base fee (€)", perKm: "Per km (€)", perKg: "Per kg (€)", fuelSurchargePct: "Fuel surcharge (0–1)", taxRate: "VAT rate (0–0.5)", minimumCharge: "Minimum charge (€)", volumetricDivisor: "Volumetric divisor" };

function CompanyTab() {
  const { data, reload } = useApi<any>("/api/admin/company");
  const [f, setF] = useState<any>(null);
  const { busy, error, run } = useAction();
  useEffect(() => { if (data) setF({ name: data.name, tariff: { ...data.tariff }, settings: { ...data.settings } }); }, [data]);
  if (!f) return null;
  const numField = (group: "tariff" | "settings", k: string, l: string) => (
    <Field key={k} label={l}><input className="input" type="number" step="any" value={f[group][k] ?? ""} onChange={(e) => setF({ ...f, [group]: { ...f[group], [k]: Number(e.target.value) } })} /></Field>
  );
  const strip = (o: any) => Object.fromEntries(Object.entries(o).filter(([k, v]) => !k.startsWith("_") && typeof v !== "object"));
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/admin/company", { method: "PATCH", json: { name: f.name, tariff: strip(f.tariff), settings: strip(f.settings) } }), reload); }}>
      <Card title="Company"><Field label="Name"><input className="input max-w-md" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><p className="mt-2 text-xs text-muted">Plan: {data.plan} · status {data.status}</p></Card>
      <Card title="Tariff" actions={<span className="text-xs text-muted">Used to quote and invoice shipments</span>}><div className="grid gap-3 sm:grid-cols-4">{Object.keys(strip(f.tariff)).map((k) => numField("tariff", k, TARIFF_LABELS[k] ?? label(k)))}</div></Card>
      <Card title="Operations"><div className="grid gap-3 sm:grid-cols-4">{Object.entries(strip(f.settings)).map(([k, v]) => typeof v === "number" ? numField("settings", k, label(k.replace(/([A-Z])/g, "_$1").toLowerCase())) : typeof v === "boolean" ? <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.settings[k]} onChange={(e) => setF({ ...f, settings: { ...f.settings, [k]: e.target.checked } })} />{label(k.replace(/([A-Z])/g, "_$1").toLowerCase())}</label> : null)}</div></Card>
      <ErrorNote error={error} />
      <button className="btn-primary" disabled={busy}>Save settings</button>
    </form>
  );
}

function MembersTab() {
  const { data, reload } = useApi<{ members: any[] }>("/api/admin/members");
  const roles = useApi<{ roles: any[] }>("/api/admin/roles").data?.roles ?? [];
  const drivers = useApi<{ drivers: any[] }>("/api/drivers").data?.drivers ?? [];
  const customers = useApi<{ customers: any[] }>("/api/customers").data?.customers ?? [];
  const [inviting, setInviting] = useState(false);
  return (
    <Card pad={false} title="Members" actions={<button className="btn-primary btn-sm" onClick={() => setInviting(true)}><Plus size={14} /> Add member</button>}>
      <Table rows={data?.members} columns={[
        { key: "user", label: "User", render: (m) => <>{m.user?.name}<div className="text-xs text-muted">{m.user?.email}</div></> },
        { key: "role", label: "Role", render: (m) => <select className="input w-44" value={m.roleKey} onChange={async (e) => { await api(`/api/admin/members/${m._id}`, { method: "PATCH", json: { roleKey: e.target.value } }); void reload(); }}>{roles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</select> },
        { key: "link", label: "Linked to", render: (m) => m.driverId ? `Driver: ${drivers.find((d) => d._id === m.driverId)?.name ?? "…"}` : m.customerId ? `Customer: ${customers.find((c) => c._id === m.customerId)?.name ?? "…"}` : "—" },
        { key: "status", label: "", render: (m) => <button className="btn-ghost btn-sm" onClick={async () => { await api(`/api/admin/members/${m._id}`, { method: "PATCH", json: { status: m.status === "active" ? "disabled" : "active" } }); void reload(); }}><Badge tone={m.status === "active" ? "ok" : "neutral"}>{m.status}</Badge></button> },
      ]} />
      {inviting && <InviteModal roles={roles} drivers={drivers} customers={customers} onClose={() => setInviting(false)} onDone={reload} />}
    </Card>
  );
}

function InviteModal({ roles, drivers, customers, onClose, onDone }: { roles: any[]; drivers: any[]; customers: any[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ email: "", name: "", roleKey: "dispatcher", driverId: "", customerId: "" });
  const [out, setOut] = useState<any>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Add member" onClose={onClose}>
      {out ? <div className="space-y-3 text-sm"><p>Added. {out.tempPassword ? <>Temporary password: <code className="mono rounded bg-raised px-1">{out.tempPassword}</code> (shown once).</> : "They can sign in with their existing password."}</p><div className="flex justify-end"><button className="btn-primary" onClick={() => { onDone(); onClose(); }}>Done</button></div></div> : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/admin/members", { json: { ...f, driverId: f.roleKey === "driver" ? f.driverId || null : null, customerId: f.roleKey === "customer" ? f.customerId || null : null } }), setOut); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
            <Field label="Email"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></Field>
          </div>
          <Field label="Role"><select className="input" value={f.roleKey} onChange={(e) => setF({ ...f, roleKey: e.target.value })}>{roles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}</select></Field>
          {f.roleKey === "driver" && <Field label="Driver profile"><select className="input" value={f.driverId} onChange={(e) => setF({ ...f, driverId: e.target.value })} required><option value="">Choose…</option>{drivers.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>}
          {f.roleKey === "customer" && <Field label="Customer account"><select className="input" value={f.customerId} onChange={(e) => setF({ ...f, customerId: e.target.value })} required><option value="">Choose…</option>{customers.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}</select></Field>}
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Add</button></div>
        </form>
      )}
    </Modal>
  );
}

function RolesTab() {
  const { data, reload } = useApi<{ roles: any[]; permissions: { code: string; module: string; description: string }[] }>("/api/admin/roles");
  const can = useCan();
  const [edit, setEdit] = useState<any>(null);
  const modules = [...new Set(data?.permissions.map((p) => p.module))];
  return (
    <Card pad={false} title="Roles" actions={can("roles.manage") && <button className="btn-primary btn-sm" onClick={() => setEdit({ name: "", permissions: [] })}><Plus size={14} /> Custom role</button>}>
      <Table rows={data?.roles} onRow={can("roles.manage") ? (r) => setEdit({ ...r }) : undefined} columns={[
        { key: "name", label: "Role", render: (r) => <>{r.name} {r.system && <Badge>built-in</Badge>}<div className="text-xs text-muted">{r.description}</div></> },
        { key: "permissions", label: "Permissions", render: (r) => <span className="text-xs text-muted">{r.permissions.length}</span> },
        { key: "members", label: "Members", align: "right" },
      ]} />
      {edit && data && (
        <Modal open wide title={edit._id ? edit.name : "New role"} onClose={() => setEdit(null)}>
          <div className="space-y-3">
            <Field label="Name"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <div className="grid max-h-[50vh] gap-3 overflow-y-auto sm:grid-cols-2">{modules.map((m) => (
              <div key={m} className="rounded-lg border border-line p-2"><div className="mb-1 text-xs font-semibold uppercase text-muted">{m}</div>
                {data.permissions.filter((p) => p.module === m).map((p) => <label key={p.code} className="flex items-start gap-2 py-0.5 text-sm"><input type="checkbox" className="mt-1" checked={edit.permissions.includes(p.code)} onChange={(e) => setEdit({ ...edit, permissions: e.target.checked ? [...edit.permissions, p.code] : edit.permissions.filter((x: string) => x !== p.code) })} /><span><span className="mono text-xs">{p.code}</span><br /><span className="text-xs text-muted">{p.description}</span></span></label>)}
              </div>
            ))}</div>
            <div className="flex justify-between gap-2">
              {edit._id && !edit.system ? <button className="btn-danger" onClick={async () => { await api(`/api/admin/roles/${edit._id}`, { method: "DELETE" }); setEdit(null); void reload(); }}>Delete</button> : <span />}
              <div className="flex gap-2"><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" onClick={async () => { const json = { name: edit.name, description: edit.description, permissions: edit.permissions }; await api(edit._id ? `/api/admin/roles/${edit._id}` : "/api/admin/roles", { method: edit._id ? "PUT" : "POST", json }); setEdit(null); void reload(); }}>Save</button></div>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}

/** Shared by staff settings (/api/system) and the customer portal (/api/account). */
export function WebhooksTab({ base }: { base: string }) {
  const { data, reload } = useApi<{ endpoints: any[]; events: string[] }>(`${base}/webhooks`);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const deliveries = useApi<{ events: any[] }>(open ? `${base}/webhooks/${open}/events` : null, { refreshMs: 5000 });
  return (
    <div className="space-y-4">
      <Card pad={false} title="Endpoints" actions={<button className="btn-primary btn-sm" onClick={() => setAdding(true)}><Plus size={14} /> Endpoint</button>}>
        <Table rows={data?.endpoints} onRow={(e) => setOpen(e._id)} columns={[
          { key: "url", label: "URL", render: (e) => <><span className="mono text-xs">{e.url}</span><div className="text-xs text-muted">{e.description}</div></> },
          { key: "events", label: "Events", render: (e) => <span className="text-xs">{e.events.join(", ")}</span> },
          { key: "health", label: "Last delivery", render: (e) => e.lastDeliveryAt ? <span className={e.failureCount ? "text-bad" : "text-ok"}>{ago(e.lastDeliveryAt)}{e.failureCount ? ` · ${e.failureCount} failing` : ""}</span> : "—" },
          { key: "act", label: "", render: (e) => <div className="flex gap-1" onClick={(ev) => ev.stopPropagation()}>
            <button className="btn-ghost p-1.5" title="Send test" onClick={async () => { await api(`${base}/webhooks/${e._id}/test`, { json: {} }); setOpen(e._id); }}><Send size={14} /></button>
            <button className="btn-ghost p-1.5" title="Delete" onClick={async () => { if (confirm("Delete endpoint?")) { await api(`${base}/webhooks/${e._id}`, { method: "DELETE" }); void reload(); } }}><Trash2 size={14} /></button>
          </div> },
        ]} />
      </Card>
      {secret && <Card><p className="text-sm">Signing secret (shown once): <code className="mono rounded bg-raised px-1">{secret}</code> <button className="btn-ghost p-1" onClick={() => navigator.clipboard.writeText(secret)}><Copy size={13} /></button></p><p className="mt-1 text-xs text-muted">Verify the <code>x-logitrack-signature</code> header: HMAC-SHA256 of <code>{"{t}.{body}"}</code> with this secret.</p></Card>}
      {open && <Card pad={false} title="Deliveries">
        <Table rows={deliveries.data?.events} columns={[
          { key: "createdAt", label: "When", render: (d) => dateTime(d.createdAt) },
          { key: "event", label: "Event", render: (d) => <span className="mono text-xs">{d.event}</span> },
          { key: "status", label: "Status", render: (d) => <><Badge tone={d.status === "delivered" ? "ok" : d.status === "failed" ? "bad" : "warn"}>{d.status}</Badge> <span className="text-xs text-muted">{d.attempts} attempt(s){d.lastStatusCode ? ` · HTTP ${d.lastStatusCode}` : ""}</span>{d.lastError && <div className="text-xs text-bad">{d.lastError}</div>}</> },
          { key: "act", label: "", render: (d) => d.status !== "delivered" && <button className="btn-ghost btn-sm" onClick={async () => { await api(`${base}/webhook-events/${d._id}/redeliver`, { json: {} }); void deliveries.reload(); }}>Redeliver</button> },
        ]} />
      </Card>}
      {adding && data && <EndpointModal base={base} events={data.events} onClose={() => setAdding(false)} onDone={(s) => { setSecret(s); void reload(); }} />}
    </div>
  );
}

function EndpointModal({ base, events, onClose, onDone }: { base: string; events: string[]; onClose: () => void; onDone: (secret: string) => void }) {
  const [f, setF] = useState({ url: "https://", description: "", events: ["shipment.delivered"] });
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Webhook endpoint" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`${base}/webhooks`, { json: { ...f, description: f.description || undefined } }), (r: any) => { onDone(r.secret); onClose(); }); }}>
        <Field label="URL"><input className="input mono" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} required /></Field>
        <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="grid max-h-56 grid-cols-2 gap-1 overflow-y-auto text-sm">{events.map((ev) => <label key={ev} className="flex items-center gap-2"><input type="checkbox" checked={f.events.includes(ev)} onChange={(e) => setF({ ...f, events: e.target.checked ? [...f.events, ev] : f.events.filter((x) => x !== ev) })} /><span className="mono text-xs">{ev}</span></label>)}</div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function AuditTab() {
  const [q, setQ] = useState("");
  const { data } = useApi<{ events: any[] }>(`/api/system/audit${q ? `?action=${encodeURIComponent(q)}` : ""}`);
  return (
    <Card pad={false} title={<input className="input w-64 font-normal" placeholder="Filter by action (e.g. shipment.)" value={q} onChange={(e) => setQ(e.target.value)} />}>
      <Table dense rows={data?.events} columns={[
        { key: "at", label: "When", render: (e) => dateTime(e.at) },
        { key: "actor", label: "Who", render: (e) => <>{e.actor?.name}<div className="text-[11px] text-muted">{e.actor?.role}</div></> },
        { key: "action", label: "Action", render: (e) => <span className="mono text-xs">{e.action}</span> },
        { key: "entity", label: "Entity", render: (e) => <span className="text-xs text-muted">{e.entity?.type} {String(e.entity?.id ?? "").slice(-6)}</span> },
        { key: "data", label: "Details", render: (e) => <span className="mono text-[11px] text-muted">{JSON.stringify(e.data ?? {}).slice(0, 120)}</span> },
      ]} />
    </Card>
  );
}

function JobsTab() {
  const { data, reload } = useApi<any>("/api/system/jobs", { refreshMs: 5000 });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Scheduled" pad={false}>
        <ul>{data?.scheduled?.map((s: any) => <li key={s.name} className="flex items-center justify-between border-b border-line px-4 py-2 text-sm last:border-0"><span><span className="mono text-xs">{s.name}</span><div className="text-xs text-muted">every {Math.round(s.everyMs / 60000)} min</div></span><button className="btn-secondary btn-sm" onClick={async () => { await api("/api/system/jobs/run", { json: { name: s.name } }); void reload(); }}>Run now</button></li>)}</ul>
      </Card>
      <Card title="Queue" pad={false}>
        <div className="flex flex-wrap gap-3 p-4 text-sm">{Object.entries(data?.stats ?? {}).map(([k, v]) => <span key={k}><span className="text-muted">{k}</span> {String(v)}</span>)}</div>
        <Table dense rows={data?.recent?.map((j: any, i: number) => ({ ...j, _id: j.id ?? String(i) }))} columns={[
          { key: "name", label: "Job", render: (j: any) => <span className="mono text-xs">{j.name}</span> },
          { key: "state", label: "State", render: (j: any) => <><Badge tone={j.state === "completed" ? "ok" : j.state === "failed" ? "bad" : "neutral"}>{j.state}</Badge>{j.failedReason && <div className="text-[11px] text-bad">{j.failedReason}</div>}</> },
          { key: "at", label: "When", render: (j: any) => ago(j.finishedOn ?? j.timestamp) },
          { key: "x", label: "", render: (j: any) => j.state === "failed" && <button className="btn-ghost btn-sm" onClick={async () => { await api(`/api/system/jobs/${j.id}/retry`, { json: {} }); void reload(); }}>Retry</button> },
        ]} />
      </Card>
    </div>
  );
}

function AccountTab() {
  const { data, reload } = useApi<{ sessions: any[] }>("/api/auth/sessions");
  const user = useSession().session?.user;
  const [pw, setPw] = useState({ current: "", next: "" });
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState(false);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Password">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setOk(false); void run(() => api("/api/auth/password", { json: pw }), () => { setOk(true); setPw({ current: "", next: "" }); void reload(); }); }}>
          <p className="text-sm text-muted">{user?.email}</p>
          <Field label="Current password"><input className="input" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password (10+ characters)"><input className="input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
          <ErrorNote error={error} />{ok && <p className="text-sm text-ok">Changed. Your other sessions were signed out.</p>}
          <button className="btn-primary" disabled={busy}>Change password</button>
        </form>
      </Card>
      <Card title="Signed-in devices" pad={false}>
        <ul>{data?.sessions.map((s) => <li key={s.id} className="flex items-center justify-between border-b border-line px-4 py-2 text-sm last:border-0"><span className="truncate">{s.userAgent?.slice(0, 60) ?? "Unknown"}<div className="text-xs text-muted">{s.ip} · {ago(s.createdAt)}</div></span><button className="btn-ghost btn-sm" onClick={async () => { await api(`/api/auth/sessions/${s.id}`, { method: "DELETE" }); void reload(); }}>Sign out</button></li>)}</ul>
      </Card>
    </div>
  );
}
