import { useCallback, useEffect, useRef, useState } from "react";

/** Access token lives in memory only; the refresh token is an httpOnly cookie scoped to /api/auth. */
let token: string | null = null;
let refreshing: Promise<SessionPayload | null> | null = null;
const listeners = new Set<(s: SessionPayload | null) => void>();

export interface SessionUser {
  id: string; name: string; email: string; isSuperAdmin: boolean; companyId: string | null; companyName: string | null;
  role: string | null; roleName: string | null; permissions: string[]; driverId: string | null; customerId: string | null;
}
export interface SessionPayload { accessToken: string; user: SessionUser; companies: { id: string; name: string; role: string; status: string }[] }

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export const getToken = () => token;
export const onSession = (fn: (s: SessionPayload | null) => void) => { listeners.add(fn); return () => listeners.delete(fn); };
function publish(s: SessionPayload | null) { token = s?.accessToken ?? null; for (const l of listeners) l(s); }

export async function refreshSession(companyId?: string | null): Promise<SessionPayload | null> {
  if (refreshing && companyId === undefined) return refreshing;
  const p = fetch("/api/auth/refresh", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(companyId === undefined ? {} : { companyId }) })
    .then(async (r) => (r.ok ? ((await r.json()) as SessionPayload) : null))
    .catch(() => null)
    .then((s) => { publish(s); return s; })
    .finally(() => { if (refreshing === p) refreshing = null; });
  if (companyId === undefined) refreshing = p;
  return p;
}

export async function login(email: string, password: string) {
  const s = await api<SessionPayload>("/api/auth/login", { method: "POST", json: { email, password }, noRefresh: true });
  publish(s);
  return s;
}
export async function logout() {
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
  publish(null);
}
export const setSession = publish;

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

interface Opts { method?: string; json?: unknown; idempotencyKey?: string; noRefresh?: boolean; form?: FormData }

export async function api<T = any>(path: string, o: Opts = {}): Promise<T> {
  const run = () => fetch(path, {
    method: o.method ?? (o.json !== undefined || o.form ? "POST" : "GET"),
    credentials: "include",
    headers: { ...(o.json !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(o.idempotencyKey ? { "Idempotency-Key": o.idempotencyKey } : {}) },
    body: o.form ?? (o.json !== undefined ? JSON.stringify(o.json) : undefined),
  });
  let res = await run();
  if (res.status === 401 && !o.noRefresh && (await refreshSession())) res = await run();
  const ct = res.headers.get("content-type") ?? "";
  const body = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, (body as any)?.error ?? `Request failed (${res.status})`, (body as any)?.code);
  return body as T;
}

/** Fetches a protected file (POD photo, label) as an object URL. */
export async function blobUrl(path: string) {
  const res = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {}, credentials: "include" });
  if (!res.ok) throw new ApiError(res.status, "Could not load file");
  return URL.createObjectURL(await res.blob());
}

export function useApi<T = any>(path: string | null, opts: { refreshMs?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const current = useRef(path);
  current.current = path;
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    try {
      const d = await api<T>(path);
      if (current.current === path) { setData(d); setError(null); }
    } catch (e) { if (current.current === path) setError((e as Error).message); }
    finally { if (current.current === path) setLoading(false); }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!opts.refreshMs || !path) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, opts.refreshMs);
    return () => clearInterval(t);
  }, [load, opts.refreshMs, path]);
  return { data, error, loading, reload: load, setData };
}

/** Runs a mutation with busy/error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <R,>(fn: () => Promise<R>, after?: (r: R) => void) => {
    setBusy(true); setError(null);
    try { const r = await fn(); after?.(r); return r; } catch (e) { setError((e as Error).message); return undefined; } finally { setBusy(false); }
  }, []);
  return { busy, error, run, setError };
}
