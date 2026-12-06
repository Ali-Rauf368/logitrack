import clsx from "clsx";
import { BarChart3, Bell, Building2, ClipboardList, Gauge, LogOut, Map, Package, Receipt, Route as RouteIcon, Settings, Truck, Users, Warehouse, Wallet, Wifi, WifiOff, UserRound, Menu } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api, logout, refreshSession, useApi } from "@/lib/api";
import { ago } from "@/lib/format";
import { homeFor, useCan, useSession, useUser } from "@/lib/session";
import { useSocketEvent, useSocketStatus } from "@/lib/socket";

const NAV: { to: string; label: string; icon: ReactNode; perms: string[]; staffOnly?: boolean; end?: boolean }[] = [
  { to: "/", label: "Operations", icon: <Gauge size={17} />, perms: ["analytics.read"], end: true },
  { to: "/shipments", label: "Shipments", icon: <Package size={17} />, perms: ["shipments.read"], staffOnly: true },
  { to: "/dispatch", label: "Dispatch", icon: <ClipboardList size={17} />, perms: ["dispatch.assign"] },
  { to: "/tracking", label: "Live map", icon: <Map size={17} />, perms: ["tracking.read"], staffOnly: true },
  { to: "/routes", label: "Routes", icon: <RouteIcon size={17} />, perms: ["routes.manage"] },
  { to: "/fleet", label: "Fleet", icon: <Truck size={17} />, perms: ["fleet.read"] },
  { to: "/drivers", label: "Drivers", icon: <Users size={17} />, perms: ["drivers.read"] },
  { to: "/warehouse", label: "Warehouses", icon: <Warehouse size={17} />, perms: ["warehouse.read"] },
  { to: "/customers", label: "Customers", icon: <Building2 size={17} />, perms: ["customers.read"] },
  { to: "/billing", label: "Billing", icon: <Receipt size={17} />, perms: ["billing.manage", "billing.read"], staffOnly: true },
  { to: "/expenses", label: "Expenses", icon: <Wallet size={17} />, perms: ["expenses.approve", "billing.manage"] },
  { to: "/analytics", label: "Analytics", icon: <BarChart3 size={17} />, perms: ["analytics.read"] },
  { to: "/settings", label: "Settings", icon: <Settings size={17} />, perms: ["company.settings", "members.manage", "roles.manage", "webhooks.manage", "audit.read"], staffOnly: true },
  { to: "/platform", label: "Platform", icon: <Building2 size={17} />, perms: ["platform.companies"] },
];

export function AppShell() {
  const user = useUser();
  const can = useCan();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  const items = NAV.filter((n) => can(...n.perms) && !(n.staffOnly && user?.customerId) && (n.to === "/platform" || user?.companyId));
  return (
    <div className="flex min-h-full">
      <aside className={clsx("fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-line bg-surface transition-transform lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
        <div className="flex h-14 items-center gap-2 border-b border-line px-4">
          <img src="/icon.svg" alt="" className="h-7 w-7" />
          <span className="font-semibold tracking-tight">LogiTrack</span>
        </div>
        <CompanySwitcher />
        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => clsx("flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm", isActive ? "bg-accent-soft font-medium text-accent-strong" : "text-muted hover:bg-raised hover:text-ink")}>
              {n.icon}{n.label}
            </NavLink>
          ))}
        </nav>
        <UserFooter />
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/20 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-60">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur">
          <button className="btn-ghost p-2 lg:hidden" onClick={() => setOpen(true)} aria-label="Menu"><Menu size={18} /></button>
          <div className="flex-1" />
          <LiveDot />
          <Notifications />
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6"><Outlet /></main>
      </div>
    </div>
  );
}

function CompanySwitcher() {
  const { session } = useSession();
  const navigate = useNavigate();
  if (!session) return null;
  const many = session.companies.length > 1 || session.user.isSuperAdmin;
  return (
    <div className="border-b border-line px-3 py-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-subtle">Company</div>
      {many ? (
        <select className="input mt-1 py-1.5" value={session.user.companyId ?? ""} onChange={async (e) => { const s = await refreshSession(e.target.value || null); navigate(homeFor(s?.user ?? null)); }}>
          {session.user.isSuperAdmin && <option value="">Platform (all companies)</option>}
          {session.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      ) : <div className="mt-0.5 truncate text-sm font-medium">{session.user.companyName}</div>}
      <div className="mt-1 text-xs text-muted">{session.user.roleName}</div>
    </div>
  );
}

function UserFooter() {
  const user = useUser();
  const navigate = useNavigate();
  return (
    <div className="flex items-center gap-2 border-t border-line p-3">
      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-raised"><UserRound size={16} className="text-muted" /></div>
      <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{user?.name}</div><div className="truncate text-xs text-muted">{user?.email}</div></div>
      <button className="btn-ghost p-2" title="Sign out" onClick={async () => { await logout(); navigate("/login"); }}><LogOut size={16} /></button>
    </div>
  );
}

function LiveDot() {
  const up = useSocketStatus();
  return <span className={clsx("hidden items-center gap-1 text-xs sm:flex", up ? "text-ok" : "text-subtle")} title={up ? "Live updates connected" : "Live updates disconnected"}>{up ? <Wifi size={14} /> : <WifiOff size={14} />}{up ? "Live" : "Offline"}</span>;
}

export function Notifications() {
  const user = useUser();
  const { data, reload, setData } = useApi<{ notifications: any[]; unread: number }>(user?.companyId ? "/api/system/notifications" : null);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  useSocketEvent("notification", (n) => setData((d) => ({ notifications: [n, ...(d?.notifications ?? [])].slice(0, 50), unread: (d?.unread ?? 0) + 1 })));
  if (!user?.companyId) return null;
  return (
    <div className="relative">
      <button className="btn-ghost relative p-2" onClick={() => setOpen(!open)} aria-label="Notifications">
        <Bell size={18} />
        {Boolean(data?.unread) && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-semibold text-white">{data!.unread > 99 ? "99+" : data!.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5"><span className="text-sm font-semibold">Notifications</span><button className="text-xs text-accent hover:underline" onClick={async () => { await api("/api/system/notifications/read", { json: {} }); void reload(); }}>Mark all read</button></div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {!data?.notifications.length && <li className="p-4 text-sm text-muted">No notifications.</li>}
            {data?.notifications.map((n) => (
              <li key={n._id}>
                <button className={clsx("block w-full border-b border-line px-4 py-2.5 text-left last:border-0 hover:bg-raised", !n.readAt && "bg-accent-soft/40")} onClick={() => { setOpen(false); if (n.link) navigate(n.link); void api("/api/system/notifications/read", { json: { ids: [n._id] } }); }}>
                  <div className={clsx("text-sm font-medium", n.severity === "critical" && "text-bad", n.severity === "warning" && "text-warn")}>{n.title}</div>
                  {n.body && <div className="text-xs text-muted">{n.body}</div>}
                  <div className="mt-0.5 text-[11px] text-subtle">{ago(n.createdAt)}</div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
