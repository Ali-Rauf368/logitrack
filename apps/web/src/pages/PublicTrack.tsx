import { Package } from "lucide-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { dateTime, label } from "@/lib/format";
import { StatusBadge } from "@/components/ui";

/** Public tracking page (no login): what's printed as the QR code on every label. */
export default function PublicTrack() {
  const { code } = useParams();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () => fetch(`/api/public/track/${encodeURIComponent(code ?? "")}`).then(async (r) => { if (!r.ok) throw new Error(r.status === 404 ? "We couldn't find that tracking code." : "Tracking is unavailable right now."); return r.json(); }).then((d) => !stop && setData(d)).catch((e) => !stop && setErr(e.message));
    void load(); const t = setInterval(load, 30_000);
    return () => { stop = true; clearInterval(t); };
  }, [code]);
  return (
    <div className="min-h-screen bg-canvas px-4 py-10">
      <div className="mx-auto max-w-md">
        <div className="mb-6 flex items-center gap-2 font-semibold"><Package className="text-accent" size={20} /> {data?.carrier ?? "LogiTrack"} tracking</div>
        {err && <p className="card p-6 text-center text-sm text-muted">{err}</p>}
        {data && (
          <div className="card p-6">
            <div className="flex items-center justify-between"><span className="mono text-lg">{data.trackingCode}</span><StatusBadge status={data.status} delayed={data.delayed} /></div>
            <p className="mt-2 text-sm text-muted">{data.from} → {data.to} · {label(data.serviceLevel)}</p>
            <div className="mt-4 rounded-lg bg-raised p-3 text-sm">{data.deliveredAt ? <>Delivered {dateTime(data.deliveredAt)}</> : data.eta ? <>Arriving around <b>{dateTime(data.eta)}</b></> : data.promisedBy ? <>Expected by {dateTime(data.promisedBy)}</> : "We'll update this as your shipment moves."}{data.delayed && !data.deliveredAt && <div className="text-warn">Running a little late.</div>}</div>
            <ol className="mt-5 space-y-3 border-l border-line pl-4">{[...data.events].reverse().filter((e: any) => e.status).map((e: any, i: number) => <li key={i} className="text-sm"><div className="font-medium">{label(e.status)}</div><div className="text-xs text-muted">{dateTime(e.at)}</div></li>)}</ol>
          </div>
        )}
      </div>
    </div>
  );
}
