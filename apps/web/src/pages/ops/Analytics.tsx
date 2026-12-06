import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useApi } from "@/lib/api";
import { km, label, money, moneyShort, num, pct } from "@/lib/format";
import { Card, PageHeader, Stat, Table } from "@/components/ui";

const PALETTE = ["#0f766e", "#1d4ed8", "#b45309", "#7c3aed", "#be185d", "#475569"];

export default function Analytics() {
  const [days, setDays] = useState(30);
  const o = useApi<any>(`/api/analytics/overview?days=${days}`).data;
  const drivers = useApi<{ drivers: any[] }>(`/api/analytics/drivers?days=${days}`).data?.drivers;
  const fleet = useApi<{ vehicles: any[] }>(`/api/fleet/report?days=${days}`).data?.vehicles;
  const k = o?.kpis;
  return (
    <>
      <PageHeader title="Analytics" subtitle="Delivery performance, vehicle utilisation, fuel and drivers" actions={<select className="input w-36" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={60}>Last 60 days</option><option value={90}>Last 90 days</option></select>} />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label="Delivery success" value={pct(k?.successRate, 1)} />
        <Stat label="On time" value={pct(k?.onTimeRate, 1)} />
        <Stat label="First attempt" value={pct(k?.firstAttemptRate, 1)} />
        <Stat label="Revenue" value={moneyShort(k?.revenue)} />
        <Stat label="Fuel cost" value={moneyShort(k?.fuelCost)} hint={`${num(k?.fuelLiters)} l`} />
        <Stat label="Fuel / km" value={money(k?.fuelCostPerKm)} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Revenue from deliveries per day" className="lg:col-span-2">
          <div className="h-60"><ResponsiveContainer>
            <LineChart data={o?.daily ?? []} margin={{ left: -10, right: 8, top: 8 }}>
              <CartesianGrid stroke="#e3e7ec" vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} tick={{ fontSize: 11, fill: "#5d6b7c" }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis tick={{ fontSize: 11, fill: "#5d6b7c" }} tickLine={false} axisLine={false} tickFormatter={(v) => `€${v}`} />
              <Tooltip formatter={(v) => money(Number(v))} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
              <Line type="monotone" dataKey="revenue" stroke="#0f766e" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer></div>
        </Card>
        <Card title="Top customers">
          <ul className="space-y-2 text-sm">{o?.topCustomers.map((c: any) => <li key={c.name} className="flex justify-between"><span className="truncate">{c.name}</span><span className="tabular-nums text-muted">{money(c.revenue)}</span></li>)}</ul>
        </Card>
        <Card title="Exceptions by type">
          <div className="h-56"><ResponsiveContainer>
            <BarChart data={(o?.exceptions ?? []).map((e: any) => ({ ...e, name: label(e.type) }))} layout="vertical" margin={{ left: 40, right: 8 }}>
              <XAxis type="number" hide allowDecimals={false} /><YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: "#5d6b7c" }} width={110} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={{ borderRadius: 8, fontSize: 12 }} /><Bar dataKey="count" fill="#b45309" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </Card>
        <Card title="Approved driver expenses">
          <div className="h-56"><ResponsiveContainer>
            <PieChart><Pie data={o?.expenses ?? []} dataKey="amount" nameKey="category" innerRadius={45} outerRadius={80} paddingAngle={2}>{(o?.expenses ?? []).map((_: any, i: number) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip formatter={(v, n) => [money(Number(v)), label(String(n))]} contentStyle={{ borderRadius: 8, fontSize: 12 }} /></PieChart>
          </ResponsiveContainer></div>
        </Card>
        <Card title="Shipments by status">
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">{Object.entries(o?.statuses ?? {}).sort((a: any, b: any) => b[1] - a[1]).map(([s, n]) => <li key={s} className="flex justify-between"><span className="text-muted">{label(s)}</span><span className="tabular-nums">{n as number}</span></li>)}</ul>
        </Card>
      </div>
      <Card title="Driver performance" pad={false} className="mt-4">
        <Table rows={drivers} columns={[
          { key: "name", label: "Driver" },
          { key: "delivered", label: "Delivered", align: "right" },
          { key: "successRate", label: "Success", align: "right", render: (d) => pct(d.successRate) },
          { key: "onTimeRate", label: "On time", align: "right", render: (d) => pct(d.onTimeRate) },
          { key: "firstAttemptRate", label: "1st attempt", align: "right", render: (d) => pct(d.firstAttemptRate) },
          { key: "failedAttempts", label: "Failed attempts", align: "right" },
          { key: "declined", label: "Declined", align: "right" },
          { key: "flaggedPod", label: "Flagged POD", align: "right", render: (d) => <span className={d.flaggedPod ? "text-warn" : ""}>{d.flaggedPod}</span> },
          { key: "km", label: "Distance", align: "right", render: (d) => km(d.km) },
          { key: "revenue", label: "Revenue", align: "right", render: (d) => money(d.revenue) },
        ]} />
      </Card>
      <Card title="Vehicle utilisation and fuel" pad={false} className="mt-4">
        <Table rows={fleet} columns={[
          { key: "plate", label: "Vehicle", render: (v) => <><span className="mono">{v.plate}</span><div className="text-xs text-muted">{label(v.type)}</div></> },
          { key: "utilisation", label: "Days active", align: "right", render: (v) => `${v.utilisation}%` },
          { key: "deliveries", label: "Deliveries", align: "right" },
          { key: "km", label: "Distance", align: "right", render: (v) => km(v.km) },
          { key: "fuel", label: "Fuel", align: "right", render: (v) => <>{v.fuelLiters} l<div className="text-xs text-muted">{money(v.fuelCost)}</div></> },
          { key: "per100", label: "l/100 km", align: "right", render: (v) => <>{v.actualPer100 ?? "—"}<div className={v.actualPer100 > v.expectedPer100 * 1.1 ? "text-xs text-bad" : "text-xs text-muted"}>expected {v.expectedPer100}</div></> },
          { key: "costPerKm", label: "Cost / km", align: "right", render: (v) => money(v.costPerKm) },
          { key: "maintenanceCost", label: "Maintenance", align: "right", render: (v) => <>{money(v.maintenanceCost)}{v.breakdowns > 0 && <div className="text-xs text-bad">{v.breakdowns} breakdown</div>}</> },
        ]} />
      </Card>
    </>
  );
}
