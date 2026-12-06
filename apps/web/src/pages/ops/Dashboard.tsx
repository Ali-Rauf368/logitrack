import { AlertTriangle, Clock, PackageCheck } from "lucide-react";
import { Link } from "react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useApi } from "@/lib/api";
import { ago, label, money, moneyShort, num, pct } from "@/lib/format";
import { useSocketEvent } from "@/lib/socket";
import { Card, PageHeader, Stat, StatusBadge, Table } from "@/components/ui";
import { RouteLine } from "@/components/shipment";

export default function Dashboard() {
  const { data, reload } = useApi<any>("/api/analytics/overview?days=30", { refreshMs: 60_000 });
  const pending = useApi<{ shipments: any[] }>("/api/shipments?status=requested&limit=8");
  const problems = useApi<{ shipments: any[] }>("/api/shipments?exceptions=true&limit=8");
  const delayed = useApi<{ shipments: any[] }>("/api/shipments?delayed=true&status=accepted,picked_up,in_transit,out_for_delivery,on_hold&limit=8");
  useSocketEvent("shipment:update", () => { void pending.reload(); void problems.reload(); void delayed.reload(); });
  const k = data?.kpis;
  return (
    <>
      <PageHeader title="Operations" subtitle="Last 30 days, live where it matters" actions={<Link to="/shipments/new" className="btn-primary">New shipment</Link>} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Active deliveries" value={num(k?.active)} hint={`${num(k?.pendingApproval)} waiting for approval`} />
        <Stat label="Delivery success" value={pct(k?.successRate, 1)} hint={`${pct(k?.firstAttemptRate)} on first attempt`} tone={k && k.successRate < 0.9 ? "warn" : "ok"} />
        <Stat label="On time" value={pct(k?.onTimeRate, 1)} hint={k?.avgDeliveryHours ? `${k.avgDeliveryHours} h from booking to delivery` : undefined} tone={k && k.onTimeRate < 0.9 ? "warn" : "ok"} />
        <Stat label="Open exceptions" value={num(k?.exceptionsOpen)} hint={`${num(k?.delayedActive)} active deliveries delayed`} tone={k?.exceptionsOpen ? "warn" : "ok"} />
        <Stat label="Revenue (net)" value={moneyShort(k?.revenue)} hint={`${moneyShort(k?.collected)} collected`} />
        <Stat label="Receivables" value={moneyShort(k?.receivables)} hint={k?.overdue ? `${money(k.overdue)} overdue` : "Nothing overdue"} tone={k?.overdue ? "bad" : "ok"} />
        <Stat label="Fuel cost" value={moneyShort(k?.fuelCost)} hint={`${money(k?.fuelCostPerKm)} per delivery km`} />
        <Stat label="Fleet in use" value={pct(k?.vehicleUtilisation)} hint={k?.fleet ? Object.entries(k.fleet).map(([s, n]) => `${n} ${label(s).toLowerCase()}`).join(" · ") : undefined} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Bookings and deliveries per day" className="lg:col-span-2">
          <div className="h-64">
            <ResponsiveContainer>
              <AreaChart data={data?.daily ?? []} margin={{ left: -20, right: 8, top: 8 }}>
                <CartesianGrid stroke="#e3e7ec" vertical={false} />
                <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} tick={{ fontSize: 11, fill: "#5d6b7c" }} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={{ fontSize: 11, fill: "#5d6b7c" }} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid #e3e7ec", fontSize: 12 }} />
                <Area type="monotone" dataKey="booked" name="Booked" stroke="#1d4ed8" fill="#1d4ed8" fillOpacity={0.08} strokeWidth={2} />
                <Area type="monotone" dataKey="delivered" name="Delivered" stroke="#0f766e" fill="#0f766e" fillOpacity={0.12} strokeWidth={2} />
                <Area type="monotone" dataKey="failed" name="Returned / lost / damaged" stroke="#b91c1c" fill="#b91c1c" fillOpacity={0.08} strokeWidth={1.5} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Exceptions (30 days)">
          {!data?.exceptions.length ? <p className="text-sm text-muted">No exceptions.</p> : (
            <ul className="space-y-2">{data.exceptions.map((e: any) => <li key={e.type} className="flex items-center justify-between text-sm"><span>{label(e.type)}</span><span className="tabular-nums text-muted">{e.count}</span></li>)}</ul>
          )}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Queue title="Waiting for approval" icon={<PackageCheck size={15} className="text-info" />} rows={pending.data?.shipments} />
        <Queue title="Exceptions to handle" icon={<AlertTriangle size={15} className="text-warn" />} rows={problems.data?.shipments} />
        <Queue title="Running late" icon={<Clock size={15} className="text-bad" />} rows={delayed.data?.shipments} />
      </div>
      <div className="hidden">{reload.length}</div>
    </>
  );
}

function Queue({ title, icon, rows }: { title: string; icon: React.ReactNode; rows?: any[] }) {
  return (
    <Card title={<span className="flex items-center gap-1.5">{icon}{title}</span>} pad={false}>
      <Table rows={rows} dense empty="All clear." columns={[
        { key: "trackingCode", label: "Shipment", render: (s) => <Link className="mono text-accent hover:underline" to={`/shipments/${s._id}`}>{s.trackingCode}</Link> },
        { key: "route", label: "Route", render: (s) => <RouteLine from={s.pickup} to={s.dropoff} className="max-w-[160px] text-xs" /> },
        { key: "status", label: "", render: (s) => <div className="text-right"><StatusBadge status={s.status} /><div className="text-[11px] text-subtle">{ago(s.updatedAt)}</div></div> },
      ]} />
    </Card>
  );
}
