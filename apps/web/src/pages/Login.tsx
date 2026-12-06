import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { login } from "@/lib/api";
import { homeFor } from "@/lib/session";

const DEMO = [
  ["admin", "Company Admin: everything in the company"],
  ["ops", "Operations Manager: approvals, exceptions, billing"],
  ["dispatch", "Dispatcher: assign drivers, plan routes, live map"],
  ["fleet", "Fleet Manager: vehicles, maintenance, fuel"],
  ["warehouse", "Warehouse Staff: stock, scanning, inbound/outbound"],
  ["driver", "Driver (Jonas): driver app with today's route"],
  ["customer", "Customer (Kranich Home): book, track, pay"],
  ["platform", "Super Admin: all logistics companies"],
];

export default function LoginPage() {
  const [email, setEmail] = useState("ops@logitrack.dev");
  const [password, setPassword] = useState("logitrack-demo");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const s = await login(email, password);
      const next = params.get("next");
      navigate(next && next.startsWith("/") && !next.startsWith("//") ? next : homeFor(s.user), { replace: true });
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="grid min-h-full place-items-center p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <img src="/icon.svg" alt="" className="h-10 w-10" />
          <div><h1 className="text-xl font-semibold tracking-tight">LogiTrack</h1><p className="text-sm text-muted">Logistics & fleet management</p></div>
        </div>
        <form onSubmit={submit} className="card card-pad space-y-4">
          <div><label className="label" htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
          <div><label className="label" htmlFor="pw">Password</label><input id="pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
        <div className="mt-4 rounded-xl border border-dashed border-line p-3 text-xs text-muted">
          <div className="mb-1.5 font-medium text-ink">Demo accounts (password logitrack-demo)</div>
          {DEMO.map(([r, d]) => (
            <button key={r} type="button" className="block w-full rounded px-1 py-0.5 text-left hover:bg-raised" onClick={() => setEmail(`${r}@logitrack.dev`)}>
              <span className="mono text-ink">{r}@</span> · {d}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
