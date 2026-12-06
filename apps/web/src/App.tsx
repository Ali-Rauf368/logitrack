import { lazy, Suspense, type ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { AppShell } from "./components/layout";
import { Spinner } from "./components/ui";
import { homeFor, SessionProvider, useCan, useSession } from "./lib/session";
import LoginPage from "./pages/Login";

const Dashboard = lazy(() => import("./pages/ops/Dashboard"));
const Shipments = lazy(() => import("./pages/ops/Shipments"));
const ShipmentDetail = lazy(() => import("./pages/ops/ShipmentDetail"));
const NewShipment = lazy(() => import("./pages/ops/NewShipment"));
const Dispatch = lazy(() => import("./pages/ops/Dispatch"));
const LiveMap = lazy(() => import("./pages/ops/LiveMap"));
const Routes_ = lazy(() => import("./pages/ops/RoutesPage"));
const Customers = lazy(() => import("./pages/ops/Customers"));
const Analytics = lazy(() => import("./pages/ops/Analytics"));
const Fleet = lazy(() => import("./pages/fleet/Fleet"));
const VehicleDetail = lazy(() => import("./pages/fleet/VehicleDetail"));
const Drivers = lazy(() => import("./pages/fleet/Drivers"));
const DriverDetail = lazy(() => import("./pages/fleet/DriverDetail"));
const WarehousePage = lazy(() => import("./pages/warehouse/Warehouse"));
const Scanner = lazy(() => import("./pages/warehouse/Scanner"));
const Billing = lazy(() => import("./pages/billing/Billing"));
const InvoiceDetail = lazy(() => import("./pages/billing/InvoiceDetail"));
const Expenses = lazy(() => import("./pages/billing/Expenses"));
const Settings = lazy(() => import("./pages/settings/Settings"));
const Platform = lazy(() => import("./pages/settings/Platform"));
const DriverApp = lazy(() => import("./pages/driver/DriverApp"));
const Portal = lazy(() => import("./pages/portal/Portal"));
const PortalShipment = lazy(() => import("./pages/portal/PortalShipment"));
const PortalBook = lazy(() => import("./pages/portal/PortalBook"));
const PortalBilling = lazy(() => import("./pages/portal/PortalBilling"));
const PortalSettings = lazy(() => import("./pages/portal/PortalSettings"));
const PublicTrack = lazy(() => import("./pages/PublicTrack"));

function RequireAuth({ children, perms }: { children: ReactNode; perms?: string[] }) {
  const { session, ready } = useSession();
  const can = useCan();
  const loc = useLocation();
  if (!ready) return <Spinner />;
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (perms && !can(...perms)) return <Navigate to={homeFor(session.user)} replace />;
  return <>{children}</>;
}

function Home() {
  const { session } = useSession();
  const can = useCan();
  const home = homeFor(session?.user ?? null);
  if (home !== "/" || !can("analytics.read")) return <Navigate to={home === "/" ? "/shipments" : home} replace />;
  return <Dashboard />;
}

export function App() {
  return (
    <SessionProvider>
      <BrowserRouter>
        <Suspense fallback={<Spinner />}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/track/:code" element={<PublicTrack />} />
            <Route path="/driver/*" element={<RequireAuth perms={["shipments.update_status"]}><DriverApp /></RequireAuth>} />
            <Route path="/portal" element={<RequireAuth perms={["shipments.create"]}><Portal /></RequireAuth>} />
            <Route path="/portal/book" element={<RequireAuth perms={["shipments.create"]}><PortalBook /></RequireAuth>} />
            <Route path="/portal/shipments/:id" element={<RequireAuth><PortalShipment /></RequireAuth>} />
            <Route path="/portal/billing" element={<RequireAuth perms={["billing.read"]}><PortalBilling /></RequireAuth>} />
            <Route path="/portal/settings" element={<RequireAuth><PortalSettings /></RequireAuth>} />
            <Route element={<RequireAuth><AppShell /></RequireAuth>}>
              <Route index element={<Home />} />
              <Route path="shipments" element={<Shipments />} />
              <Route path="shipments/new" element={<NewShipment />} />
              <Route path="shipments/:id" element={<ShipmentDetail />} />
              <Route path="dispatch" element={<Dispatch />} />
              <Route path="tracking" element={<LiveMap />} />
              <Route path="routes" element={<Routes_ />} />
              <Route path="customers" element={<Customers />} />
              <Route path="analytics" element={<Analytics />} />
              <Route path="fleet" element={<Fleet />} />
              <Route path="fleet/:id" element={<VehicleDetail />} />
              <Route path="drivers" element={<Drivers />} />
              <Route path="drivers/:id" element={<DriverDetail />} />
              <Route path="warehouse" element={<WarehousePage />} />
              <Route path="warehouse/scan" element={<Scanner />} />
              <Route path="billing" element={<Billing />} />
              <Route path="billing/invoices/:id" element={<InvoiceDetail />} />
              <Route path="expenses" element={<Expenses />} />
              <Route path="settings" element={<Settings />} />
              <Route path="platform" element={<Platform />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </SessionProvider>
  );
}
