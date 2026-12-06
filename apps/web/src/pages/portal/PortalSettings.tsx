import { useApi } from "@/lib/api";
import { Card, PageHeader, Table } from "@/components/ui";
import { WebhooksTab } from "../settings/Settings";
import { PortalLayout } from "./PortalLayout";

export default function PortalSettings() {
  const stock = useApi<{ inventory: any[] }>("/api/warehouses/my-stock").data?.inventory;
  const ws = useApi<{ warehouses: any[] }>("/api/warehouses").data?.warehouses ?? [];
  return (
    <PortalLayout>
      <PageHeader title="Stock & API" subtitle="Your goods stored in our warehouses, and webhooks for your systems" />
      <Card title="Your stock" pad={false} className="mb-6">
        <Table rows={stock} empty="No stock stored with us." columns={[
          { key: "wh", label: "Warehouse", render: (r) => ws.find((w) => w._id === r.warehouseId)?.name ?? "—" },
          { key: "sku", label: "SKU", render: (r) => <><span className="mono">{r.sku}</span><div className="text-xs text-muted">{r.description}</div></> },
          { key: "onHand", label: "On hand", align: "right" },
          { key: "allocated", label: "Reserved", align: "right" },
          { key: "available", label: "Available", align: "right" },
        ]} />
      </Card>
      <h2 className="mb-2 font-semibold">Webhooks</h2>
      <p className="mb-3 text-sm text-muted">We POST signed JSON to your endpoint when your shipments change status.</p>
      <WebhooksTab base="/api/system" />
    </PortalLayout>
  );
}
