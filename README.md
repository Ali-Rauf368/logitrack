# LogiTrack

Smart logistics and fleet management SaaS for logistics companies. It covers fleet, live GPS tracking, warehouses, route optimisation, drivers and billing, with a dispatcher console, a driver PWA that works offline and a customer portal.

## Run it

```bash
npm install
npm run dev        # MongoDB (replica set) + Redis, API on :4300, web on http://localhost:3300
npm test           # API tests (Jest + Supertest, in-memory MongoDB)
npm run test:e2e   # Playwright, against the running dev stack
npm run typecheck
npm run build
```

`npm run dev` starts a project-local MongoDB and Redis, seeds demo data and runs a GPS simulator that drives the demo trucks around Berlin. Alternatively, `docker compose up` uses MongoDB and Redis containers.

| Demo login (password `logitrack-demo`) | Role |
|---|---|
| `platform@logitrack.dev` | Super admin: all tenant companies |
| `admin@logitrack.dev` | Company admin |
| `ops@logitrack.dev` | Operations manager |
| `fleet@logitrack.dev` | Fleet manager |
| `dispatch@logitrack.dev` | Dispatcher |
| `warehouse@logitrack.dev` | Warehouse staff |
| `driver@logitrack.dev` | Driver (opens the driver app at `/driver`) |
| `customer@logitrack.dev` | Customer (opens the portal at `/portal`) |
| `admin@northbridge.dev` | Admin of a second tenant, to check isolation |

## Modules

- **Fleet**: vehicle registration and documents with expiry alerts, availability and allocation checks (capacity, blocking documents, maintenance), fuel log with consumption per 100 km, maintenance, utilisation and cost reports.
- **Real-time tracking**: GPS ingest over HTTP or offline batches, live map over Socket.IO, ETA updates, delay detection, route history, circular geofences with enter/exit alerts, and an arrival alert to the customer.
- **Warehouse**: multiple sites, stock per customer, inbound and outbound queues, QR and barcode scanning (camera or USB scanner), allocation on booking, transfers, adjustments and full movement history.
- **Route optimisation**: multi-stop routes using nearest neighbour plus 2-opt/or-opt, with pickups before deliveries. Distance and fuel estimates come from Google Routes when `GOOGLE_MAPS_API_KEY` is set (traffic-aware); without it, a road-factor estimate is used.
- **Drivers**: licences by class with expiry, shifts and clock in/out, assignments (accept or decline), digital proof of delivery (signature, photo, GPS distance check) and performance metrics.
- **Billing**: tariff-based pricing, automatic invoices on delivery or monthly, credit notes, idempotent card payments through a simulated gateway (retries, decline handling, credit hold after repeated failures), driver expenses and customer statements with aging.

## Shipment workflow

`pending_approval → approved → assigned → accepted → picked_up → in_transit → out_for_delivery → delivered`, then invoiced.

Exceptions are part of the state machine:
- driver declines (back to dispatch)
- breakdown (shipments on hold, vehicle out of service)
- delay
- address change (re-priced)
- failed attempt (automatic return after the configured maximum)
- damaged or lost (invoice credited)
- failed payment

Every transition is stored as a shipment event with actor, time, reason and location, and is also written to the audit log.

## Architecture

```
apps/api   Express 5 + TypeScript, MongoDB/Mongoose, Redis, BullMQ, Socket.IO, zod
  src/core      auth (JWT + rotating refresh tokens with reuse detection), RBAC, audit, idempotency
  src/infra     db (tenant guard, transactions, after-commit hooks), queue, maps, storage (local or S3), telemetry
  src/modules   identity, fleet, drivers, customers, warehouse, shipments, tracking, routing, billing, system, analytics
apps/web   React 19 + Vite + Tailwind, Leaflet, Recharts
  ops console, driver PWA (IndexedDB outbox → /api/me/sync), customer portal, public tracking page
```

- **Multi-tenancy**: a Mongoose plugin refuses any query without `companyId`.
- **Event-driven processing**: status events are written in the same transaction as the change and fanned out by background jobs (notifications, webhooks, invoicing). An outbox sweep re-publishes anything missed.
- **Webhooks** are HMAC-signed (`x-logitrack-signature`) and retried with backoff.
- **Idempotency keys** are required on bookings and payments.
- **Error tracking and tracing**: optional Sentry (`SENTRY_DSN`) and OpenTelemetry (`OTEL_EXPORTER_OTLP_ENDPOINT`).
