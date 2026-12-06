export const money = (n: number | null | undefined, cur = "EUR") => n == null ? "—" : new Intl.NumberFormat("de-DE", { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(n);
export const moneyShort = (n: number | null | undefined) => n == null ? "—" : Math.abs(n) >= 1000 ? `€${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : money(n);
export const num = (n: number | null | undefined, d = 0) => n == null ? "—" : new Intl.NumberFormat("en-GB", { maximumFractionDigits: d }).format(n);
export const pct = (n: number | null | undefined, d = 0) => n == null ? "—" : `${(n * 100).toFixed(d)}%`;
export const date = (s: string | Date | null | undefined) => s ? new Date(s).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—";
export const dateTime = (s: string | Date | null | undefined) => s ? new Date(s).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const time = (s: string | Date | null | undefined) => s ? new Date(s).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—";
export const label = (s: string | null | undefined) => s ? s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "—";
export function ago(s: string | Date | null | undefined) {
  if (!s) return "—";
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (Math.abs(m) < 1) return "just now";
  const fmt = (v: number, u: string) => (m < 0 ? `in ${v} ${u}` : `${v} ${u} ago`);
  const a = Math.abs(m);
  if (a < 60) return fmt(a, "min");
  if (a < 48 * 60) return fmt(Math.round(a / 60), "h");
  return fmt(Math.round(a / 1440), "d");
}
export const km = (n: number | null | undefined) => n == null ? "—" : `${num(n, n < 10 ? 1 : 0)} km`;
export const duration = (min: number | null | undefined) => min == null ? "—" : min < 60 ? `${Math.round(min)} min` : `${Math.floor(min / 60)} h ${Math.round(min % 60)} min`;
