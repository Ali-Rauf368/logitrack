import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { onSession, refreshSession, type SessionPayload } from "./api";

const Ctx = createContext<{ session: SessionPayload | null; ready: boolean }>({ session: null, ready: false });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionPayload | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const off = onSession((s) => setSession(s));
    void refreshSession().finally(() => setReady(true));
    // Access tokens last 15 minutes: refresh a little before.
    const t = setInterval(() => { void refreshSession(); }, 12 * 60_000);
    return () => { off(); clearInterval(t); };
  }, []);
  return <Ctx.Provider value={{ session, ready }}>{children}</Ctx.Provider>;
}

export const useSession = () => useContext(Ctx);
export const useUser = () => useContext(Ctx).session?.user ?? null;
export function useCan() {
  const u = useUser();
  return (...perms: string[]) => Boolean(u && perms.some((p) => u.permissions.includes(p)));
}
export function homeFor(u: SessionPayload["user"] | null) {
  if (!u) return "/login";
  if (u.isSuperAdmin && !u.companyId) return "/platform";
  if (u.driverId && u.role === "driver") return "/driver";
  if (u.customerId) return "/portal";
  if (u.role === "warehouse_staff") return "/warehouse";
  if (u.role === "dispatcher") return "/dispatch";
  if (u.role === "fleet_manager") return "/fleet";
  return "/";
}
