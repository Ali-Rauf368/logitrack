import { useSearchParams } from "react-router";
import { Link } from "react-router";
import { api, useApi } from "@/lib/api";
import { dateTime, duration, km, label, money, time } from "@/lib/format";
import { COLORS, MapView } from "@/components/map";
import { latLng } from "@/components/shipment";
import { Card, PageHeader, StatusBadge, Table } from "@/components/ui";

export default function RoutesPage() {
  const [params, setParams] = useSearchParams();
  const id = params.get("id");
  const { data, reload } = useApi<{ routes: any[] }>("/api/routes");
  const detail = useApi<any>(id ? `/api/routes/${id}` : null);
  return (
    <>
      <PageHeader title="Routes" subtitle="Planned multi-stop routes (create them from the Dispatch board)" actions={<Link to="/dispatch" className="btn-primary">Plan a route</Link>} />
      <div className="grid gap-4 xl:grid-cols-[1fr_1.2fr]">
        <Card pad={false}>
          <Table rows={data?.routes} onRow={(r) => setParams({ id: r._id })} columns={[
            { key: "name", label: "Route", render: (r) => <><div className="font-medium">{r.name}</div><div className="text-xs text-muted">{dateTime(r.departAt)}</div></> },
            { key: "driver", label: "Driver / vehicle", render: (r) => <><div>{r.driver}</div><div className="mono text-xs text-muted">{r.plate}</div></> },
            { key: "stops", label: "Shipments", align: "right", render: (r) => r.shipmentIds.length },
            { key: "km", label: "Distance", align: "right", render: (r) => <>{km(r.totalKm)}{r.naiveKm > r.totalKm && <div className="text-[11px] text-ok">−{km(r.naiveKm - r.totalKm)}</div>}</> },
            { key: "status", label: "", render: (r) => <StatusBadge status={r.status} /> },
          ]} />
        </Card>
        {detail.data && (
          <Card title={detail.data.route.name} actions={<div className="flex gap-1.5">
            {detail.data.route.status === "planned" && <button className="btn-secondary btn-sm" onClick={async () => { await api(`/api/routes/${id}/status`, { json: { status: "in_progress" } }); void detail.reload(); void reload(); }}>Start</button>}
            {["planned", "in_progress"].includes(detail.data.route.status) && <button className="btn-secondary btn-sm" onClick={async () => { await api(`/api/routes/${id}/status`, { json: { status: "completed" } }); void detail.reload(); void reload(); }}>Complete</button>}
          </div>}>
            <div className="mb-3 grid grid-cols-4 gap-2 text-sm">
              <div><div className="text-xs text-muted">Distance</div>{km(detail.data.route.totalKm)}</div>
              <div><div className="text-xs text-muted">Duration</div>{duration(detail.data.route.totalMin)}</div>
              <div><div className="text-xs text-muted">Fuel</div>{detail.data.route.fuelLiters} l · {money(detail.data.route.fuelCost)}</div>
              <div><div className="text-xs text-muted">Distances</div>{label(detail.data.route.distanceSource)}</div>
            </div>
            <MapView height={300} pins={[{ id: "s", ...latLng(detail.data.route.startLocation)!, color: COLORS.depot, label: "D" }, ...detail.data.stops.filter((s: any) => s.kind !== "return_to_depot").map((s: any) => ({ id: s._id, ...latLng(s.location)!, color: s.status === "completed" ? COLORS.delivered : s.kind === "pickup" ? COLORS.pickup : COLORS.dropoff, label: String(s.sequence) }))]}
              lines={[{ id: "r", points: [latLng(detail.data.route.startLocation)!, ...detail.data.stops.map((s: any) => latLng(s.location)!)].map((p) => [p.lat, p.lng] as [number, number]) }]} />
            <ol className="mt-3 space-y-1 text-sm">{detail.data.stops.map((s: any) => {
              const sh = detail.data.shipments.find((x: any) => x._id === s.shipmentId);
              return <li key={s._id} className="flex justify-between gap-2 rounded px-2 py-1 odd:bg-raised/50"><span><b>{s.sequence}.</b> {s.kind === "return_to_depot" ? "Back to depot" : <>{label(s.kind)} <Link to={`/shipments/${s.shipmentId}`} className="mono text-accent hover:underline">{sh?.trackingCode}</Link></>} <span className="text-muted">· {s.address}</span></span><span className="whitespace-nowrap text-xs text-muted">{time(s.plannedArrival)} {sh && <StatusBadge status={sh.status} />}</span></li>;
            })}</ol>
          </Card>
        )}
      </div>
    </>
  );
}
