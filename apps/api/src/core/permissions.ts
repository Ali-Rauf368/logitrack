/** Permission catalog. Roles are stored per company (built-in ones are re-synced from here on start). */
export const PERMISSIONS = {
  "platform.companies": "Manage all logistics companies on the platform",
  "company.settings": "Edit company settings, tariffs and billing rules",
  "members.manage": "Invite members and change their roles",
  "roles.manage": "Create custom roles and edit permissions",
  "audit.read": "Read the audit log",
  "webhooks.manage": "Manage webhook endpoints",
  "customers.read": "View customers",
  "customers.manage": "Create and edit customers and their accounts",
  "shipments.read": "View shipments (drivers and customers see only their own)",
  "shipments.create": "Book shipments",
  "shipments.approve": "Approve or reject shipment bookings",
  "shipments.manage": "Handle exceptions: cancel, hold, damage, loss, returns, address changes",
  "shipments.update_status": "Update delivery status and submit proof of delivery",
  "dispatch.assign": "Assign drivers and vehicles, reschedule failed deliveries",
  "routes.manage": "Plan and optimise routes",
  "tracking.read": "See live locations and route history",
  "tracking.write": "Send GPS location updates",
  "geofences.manage": "Create and edit geofences",
  "fleet.read": "View vehicles, documents and maintenance",
  "fleet.manage": "Register vehicles, documents and maintenance",
  "fuel.record": "Record fuel purchases",
  "drivers.read": "View drivers, licences and shifts",
  "drivers.manage": "Manage driver profiles and licences",
  "shifts.manage": "Plan driver shifts",
  "warehouse.read": "View warehouses and stock",
  "warehouse.manage": "Receive and dispatch stock, scan codes, adjust inventory",
  "billing.read": "View invoices, payments and statements (customers see only their own)",
  "billing.manage": "Issue invoices and credit notes, record payments",
  "billing.pay": "Pay invoices online",
  "expenses.submit": "Submit driver expenses",
  "expenses.approve": "Approve or reject expenses",
  "analytics.read": "View analytics dashboards",
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

const tenantAll = ALL_PERMISSIONS.filter((p) => p !== "platform.companies");

export const SYSTEM_ROLES: Record<string, { name: string; description: string; permissions: Permission[] }> = {
  company_admin: { name: "Company Admin", description: "Manages all company operations", permissions: tenantAll },
  ops_manager: {
    name: "Operations Manager", description: "Manages shipments, deliveries and exceptions",
    permissions: ["customers.read", "customers.manage", "shipments.read", "shipments.create", "shipments.approve", "shipments.manage", "dispatch.assign", "routes.manage", "tracking.read", "geofences.manage", "fleet.read", "drivers.read", "warehouse.read", "billing.read", "billing.manage", "analytics.read", "audit.read", "webhooks.manage"],
  },
  fleet_manager: {
    name: "Fleet Manager", description: "Manages vehicles, maintenance, fuel and driver records",
    permissions: ["fleet.read", "fleet.manage", "fuel.record", "drivers.read", "drivers.manage", "shifts.manage", "tracking.read", "expenses.approve", "analytics.read", "shipments.read"],
  },
  dispatcher: {
    name: "Dispatcher", description: "Assigns drivers, vehicles and routes",
    permissions: ["shipments.read", "dispatch.assign", "routes.manage", "tracking.read", "drivers.read", "shifts.manage", "fleet.read", "customers.read", "warehouse.read", "geofences.manage"],
  },
  driver: { name: "Driver", description: "Sees assigned deliveries and updates their status", permissions: ["shipments.read", "shipments.update_status", "tracking.write", "fuel.record", "expenses.submit"] },
  warehouse_staff: { name: "Warehouse Staff", description: "Manages stock and inbound/outbound shipments", permissions: ["warehouse.read", "warehouse.manage", "shipments.read", "customers.read"] },
  customer: { name: "Customer", description: "Books and tracks their own shipments", permissions: ["shipments.read", "shipments.create", "billing.read", "billing.pay", "webhooks.manage", "tracking.read"] },
};
