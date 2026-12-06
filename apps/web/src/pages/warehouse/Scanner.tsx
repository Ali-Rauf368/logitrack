import { Camera, CameraOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, useApi } from "@/lib/api";
import { dateTime, label } from "@/lib/format";
import { Badge, Card, ErrorNote, PageHeader, StatusBadge } from "@/components/ui";

declare global { interface Window { BarcodeDetector?: any } }

export default function Scanner() {
  const ws = useApi<{ warehouses: any[] }>("/api/warehouses").data?.warehouses ?? [];
  const [warehouseId, setWarehouseId] = useState("");
  const [code, setCode] = useState("");
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [log, setLog] = useState<{ code: string; at: Date; text: string }[]>([]);
  const input = useRef<HTMLInputElement>(null);

  async function lookup(c: string, action?: string) {
    setError(null);
    try {
      const r = await api("/api/warehouses/scan", { json: { code: c, warehouseId: warehouseId || undefined, action } });
      setResult({ ...r, code: c });
      setLog((l) => [{ code: c, at: new Date(), text: action ? `${label(action)} ✓` : r.kind === "shipment" ? label(r.shipment.status) : `${r.inventory.length} stock line(s)` }, ...l].slice(0, 20));
    } catch (e: any) { setError(e.message); setResult(null); }
    setCode(""); input.current?.focus();
  }
  return (
    <>
      <PageHeader title="Scanner" subtitle="Scan a shipment label (QR / tracking code) or a stock barcode. USB scanners type into the field and press Enter." actions={<select className="input w-56" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}><option value="">Any warehouse</option>{ws.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}</select>} />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void lookup(code.trim()); }}>
              <input ref={input} autoFocus className="input mono flex-1 text-lg" placeholder="LT-XXXXXXXX or barcode" value={code} onChange={(e) => setCode(e.target.value)} />
              <button className="btn-primary">Look up</button>
              <button type="button" className="btn-secondary" onClick={() => setCamera(!camera)} aria-label="Camera">{camera ? <CameraOff size={16} /> : <Camera size={16} />}</button>
            </form>
            {camera && <CameraScan onCode={(c) => { setCamera(false); void lookup(c); }} />}
            <div className="mt-3"><ErrorNote error={error} /></div>
          </Card>
          {result?.kind === "shipment" && (
            <Card title={<span className="mono">{result.shipment.trackingCode}</span>} actions={<StatusBadge status={result.shipment.status} />}>
              <div className="grid gap-2 text-sm sm:grid-cols-2">
                <div><div className="text-xs text-muted">To</div>{result.shipment.dropoff?.contactName}<br />{result.shipment.dropoff?.line1}, {result.shipment.dropoff?.city}</div>
                <div><div className="text-xs text-muted">Contents</div>{result.items.map((i: any) => <div key={i._id}>{i.quantity} × {i.description}{i.sku ? <span className="mono text-muted"> {i.sku}</span> : null}</div>)}<div className="text-muted">{result.shipment.weightKg} kg</div></div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {result.options.map((o: string) => <button key={o} className="btn-ok" onClick={() => lookup(result.code, o)}>{o === "pickup" ? "Hand to driver" : o === "receive" ? "Receive into stock" : "Book return in"}</button>)}
                {!result.options.length && <span className="text-sm text-muted">No warehouse action for this shipment right now.</span>}
                <Link to={`/shipments/${result.shipment._id}`} className="btn-ghost">Open shipment</Link>
              </div>
            </Card>
          )}
          {result?.kind === "inventory" && (
            <Card title={`Stock for ${result.code}`}>
              {result.inventory.map((r: any) => <div key={r._id} className="flex justify-between border-b border-line py-1.5 text-sm last:border-0"><span><span className="mono">{r.sku}</span> {r.description} <span className="text-muted">bin {r.bin ?? "—"}</span></span><span>{r.onHand - r.allocated} available / {r.onHand}</span></div>)}
              <div className="mt-3 text-xs text-muted">Recent: {result.movements.map((m: any) => `${label(m.type)} ${m.quantity > 0 ? "+" : ""}${m.quantity}`).join(" · ")}</div>
            </Card>
          )}
        </div>
        <Card title="This session" pad={false}>
          <ul className="text-sm">{log.map((l, i) => <li key={i} className="flex justify-between border-b border-line px-4 py-2 last:border-0"><span className="mono">{l.code}</span><span className="text-xs"><Badge>{l.text}</Badge> <span className="text-subtle">{dateTime(l.at)}</span></span></li>)}</ul>
          {!log.length && <p className="p-4 text-sm text-muted">Nothing scanned yet.</p>}
        </Card>
      </div>
    </>
  );
}

function CameraScan({ onCode }: { onCode: (c: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!window.BarcodeDetector) { setMsg("This browser has no BarcodeDetector. Type the code or use a USB scanner."); return; }
    let stream: MediaStream | null = null, stop = false;
    const detector = new window.BarcodeDetector({ formats: ["qr_code", "code_128", "ean_13", "ean_8", "code_39"] });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current) return;
        video.current.srcObject = stream; await video.current.play();
        while (!stop) {
          const codes = await detector.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) { onCode(codes[0].rawValue); break; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch (e: any) { setMsg(e.message ?? "Camera unavailable"); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [onCode]);
  return msg ? <p className="mt-3 text-sm text-warn">{msg}</p> : <video ref={video} className="mt-3 aspect-video w-full rounded-lg bg-black object-cover" muted playsInline />;
}
