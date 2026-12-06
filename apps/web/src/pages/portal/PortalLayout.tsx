import clsx from "clsx";
import { LogOut, Package } from "lucide-react";
import type { ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router";
import { logout } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Notifications } from "@/components/layout";

export function PortalLayout({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const nav = useNavigate();
  const link = ({ isActive }: { isActive: boolean }) => clsx("rounded-md px-3 py-1.5 text-sm", isActive ? "bg-accent-soft text-accent-strong" : "text-muted hover:text-ink");
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <Link to="/portal" className="flex items-center gap-2 font-semibold"><Package size={18} className="text-accent" /> {session?.user.companyName ?? "LogiTrack"}</Link>
          <nav className="flex gap-1">
            <NavLink end to="/portal" className={link}>Shipments</NavLink>
            <NavLink to="/portal/book" className={link}>Book</NavLink>
            <NavLink to="/portal/billing" className={link}>Billing</NavLink>
            <NavLink to="/portal/settings" className={link}>Stock & API</NavLink>
          </nav>
          <div className="flex items-center gap-2"><Notifications /><button className="btn-ghost p-1.5" aria-label="Sign out" onClick={async () => { await logout(); nav("/login"); }}><LogOut size={16} /></button></div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
