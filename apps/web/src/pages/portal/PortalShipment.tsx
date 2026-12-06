import { useState } from "react";
import { useParams } from "react-router";
import { useApi } from "@/lib/api";
import { dateTime, km, money } from "@/lib/format";
import { useSocketEvent, useWatchShipment } from "@/lib/socket";
import { COLORS, MapView, type Pin } from "@/components/map";
import { ActionButtons, addressLine, latLng, Timeline } from "@/components/shipment";
import { AuthImage, Card, PageHeader, StatusBadge } from "@/components/ui";
import { AddressModal } from "../ops/ShipmentDetail";
import { PortalLayout } from "./PortalLayout";

export default function PortalShipment() {
  const { id } = useParams();
  const { data: s, reload, setData } = useApi<any>(`/api/shipments/${id}`);
  const [live, setLive] = useState<any>(null);
  const [editAddr, setEditAddr] = useState(false);
  useWatchShipment(id);
  useSocketEvent("shipment:location", (p) => p.shipmentId === id && setLive(p));
  useSocketEvent("shipment:update", (u) => u.shipment?.id === id && void reload());
  if (!s) return <PortalLayout><p className="text-muted">Loading…</p></PortalLayout>;
  const origin = latLng(s.pickup.location), dest = latLng(s.dropoff.location);
  const truck = live ?? (s.tracking?.location ? { ...latLng(s.tracking.location), eta: s.tracking.eta, distanceRemainingKm: s.tracking.distanceRemainingKm } : null);
  const pins: Pin[] = [origin && { id: "o", ...origin, color: COLORS.pickup, label: "A" }, dest && { id: "d", ...dest, color: s.status === "delivered" ? COLORS.delivered : COLORS.dropoff, label: "B" }, truck?.lat && ["picked_up", "in_transit", "out_for_delivery"].includes(s.status) && { id: "t", lat: truck.lat, lng: truck.lng, color: COLORS.vehicle, label: "🚚", size: 30 }].filter(Boolean) as Pin[];
  const canChangeAddress = ["pending_approval", "approved", "assigned", "accepted", "picked_up", "in_transit", "failed_attempt", "on_hold"].includes(s.status);
  return (
    <PortalLayout>
      <PageHeader title={<span className="mono">{s.trackingCode}</span>} subtitle={s.reference} actions={<StatusBadge status={s.status} delayed={s.delayed} />} />
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <MapView height={340} pins={pins} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Card><div className="text-xs text-muted">Expected</div><div className="font-medium">{s.deliveredAt ? `Delivered ${dateTime(s.deliveredAt)}` : truck?.eta ? dateTime(truck.eta) : s.promisedBy ? `by ${dateTime(s.promisedBy)}` : "—"}</div>{s.delayed && <div className="text-xs text-warn">Running late</div>}</Card>
            <Card><div className="text-xs text-muted">Distance left</div><div className="font-medium">{truck?.distanceRemainingKm != null ? km(truck.distanceRemainingKm) : "—"}</div></Card>
            <Card><div className="text-xs text-muted">Price</div><div className="font-medium">{money(s.price?.total)}</div></Card>
          </div>
          <Card title="Addresses" actions={canChangeAddress && <button className="btn-secondary btn-sm" onClick={() => setEditAddr(true)}>Change delivery address</button>}>
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <div><div className="text-xs text-muted">From</div>{s.pickup.contactName}<br />{addressLine(s.pickup)}</div>
              <div><div className="text-xs text-muted">To</div>{s.dropoff.contactName}<br />{addressLine(s.dropoff)}</div>
            </div>
          </Card>
          {s.pod && <Card title="Proof of delivery"><p className="text-sm">Received by <b>{s.pod.recipientName}</b> · {dateTime(s.pod.at)}</p><div className="mt-2 flex gap-3">{s.pod.signatureKey && <AuthImage fileKey={s.pod.signatureKey} alt="signature" className="h-24 rounded border border-line bg-white" />}{s.pod.photoKey && <AuthImage fileKey={s.pod.photoKey} alt="delivery" className="h-24 rounded object-cover" />}</div></Card>}
        </div>
        <div className="space-y-4">
          {s.actions.length > 0 && <Card title="Actions"><ActionButtons shipment={s} onDone={setData} /></Card>}
          <Card title="History"><Timeline events={s.events} /></Card>
        </div>
      </div>
      {editAddr && <AddressModal shipment={s} onClose={() => setEditAddr(false)} onDone={setData} />}
    </PortalLayout>
  );
}
