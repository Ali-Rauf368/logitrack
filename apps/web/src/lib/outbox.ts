/**
 * Driver outbox: every action from the driver app is written to IndexedDB first and then
 * replayed to POST /api/me/sync in order. Each entry has a client id, so the server applies it
 * at most once even if a sync is interrupted and retried. Works the same online and offline.
 */
import { api, newKey } from "./api";

export interface OutboxItem { id: string; type: string; createdAt: number; [k: string]: unknown }
export interface SyncResult { id: string; ok: boolean; code?: string; error?: string; replayed?: boolean }

const DB = "logitrack-driver", STORE = "outbox";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode), req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
  });
}

const listeners = new Set<() => void>();
export const onOutboxChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const changed = () => listeners.forEach((l) => l());

export async function pending(): Promise<OutboxItem[]> {
  const all = await store<OutboxItem[]>("readonly", (s) => s.getAll());
  return all.sort((a, b) => a.createdAt - b.createdAt);
}
export async function enqueue(item: Omit<OutboxItem, "id" | "createdAt">) {
  const full = { ...item, id: newKey(), createdAt: Date.now() } as OutboxItem;
  await store("readwrite", (s) => s.put(full));
  changed();
  void flush();
  return full;
}

let flushing: Promise<SyncResult[]> | null = null;
const conflictListeners = new Set<(r: SyncResult & { item: OutboxItem }) => void>();
export const onConflict = (fn: (r: SyncResult & { item: OutboxItem }) => void) => { conflictListeners.add(fn); return () => { conflictListeners.delete(fn); }; };

export function flush(): Promise<SyncResult[]> {
  if (flushing) return flushing;
  flushing = (async () => {
    const out: SyncResult[] = [];
    try {
      if (!navigator.onLine) return out;
      const items = await pending();
      for (let i = 0; i < items.length; i += 50) {
        const batch = items.slice(i, i + 50);
        const { results } = await api<{ results: SyncResult[] }>("/api/me/sync", { json: { actions: batch.map(({ createdAt: _c, ...a }) => a) } });
        for (const r of results) {
          const item = batch.find((b) => b.id === r.id);
          // Retryable server errors stay queued; applied actions and business conflicts are removed.
          if (r.ok || (r.code && r.code !== "error")) await store("readwrite", (s) => s.delete(r.id));
          if (!r.ok && item && r.code !== "error") conflictListeners.forEach((l) => l({ ...r, item }));
          out.push(r);
        }
      }
    } catch { /* offline or server down: keep everything queued */ }
    finally { flushing = null; changed(); }
    return out;
  })();
  return flushing;
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flush());
  setInterval(() => void flush(), 20_000);
}
