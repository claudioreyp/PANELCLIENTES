import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Shell } from "./components/Shell";
import { ErrorState, LoadingState } from "./components/ui";
import { useAuth } from "./lib/auth";
import { TenantProvider, useTenant } from "./lib/tenant";
import { LoginPage } from "./pages/Login";
import { loadCatalogRoute, loadDashboardRoute, loadOperationsRoute, loadOrdersRoute } from "./lib/route-chunks";
import { posRoutes } from "./lib/staff-access";
import { lazy, Suspense } from "react";

const PublicReservationPage = lazy(() => import("./pages/Public").then((module) => ({ default: module.PublicReservationPage })));
const PublicStorePage = lazy(() => import("./pages/Public").then((module) => ({ default: module.PublicStorePage })));
const InvitationPage = lazy(() => import("./pages/Invitation").then((module) => ({ default: module.InvitationPage })));
const PasswordRecoveryPage = lazy(() => import("./pages/PasswordRecovery").then((module) => ({ default: module.PasswordRecoveryPage })));
const ActivateDevicePage = lazy(() => import("./pages/DeviceAccess").then((module) => ({ default: module.ActivateDevicePage })));
const DevicePinPage = lazy(() => import("./pages/DeviceAccess").then((module) => ({ default: module.DevicePinPage })));
const DashboardPage = lazy(() => loadDashboardRoute().then((module) => ({ default: module.DashboardPage })));
const DownloadAppPage = lazy(() => import("./pages/DownloadApp").then((module) => ({ default: module.DownloadAppPage })));
const OrdersPage = lazy(() => loadOrdersRoute().then((module) => ({ default: module.OrdersPage })));
const CatalogPage = lazy(() => loadCatalogRoute().then((module) => ({ default: module.CatalogPage })));
const DeliveryPage = lazy(() => loadOperationsRoute().then((module) => ({ default: module.DeliveryPage })));
const CashPage = lazy(() => loadOperationsRoute().then((module) => ({ default: module.CashPage })));
const InventoryPage = lazy(() => loadOperationsRoute().then((module) => ({ default: module.InventoryPage })));
const SettingsWorkspace = lazy(() => import("./components/SettingsWorkspace").then((module) => ({ default: module.SettingsWorkspace })));

function ProtectedApp() {
  const location = useLocation();
  const { context, loading, error, refresh } = useTenant();
  const { signOut } = useAuth();
  if (loading) return <LoadingState label="Preparando la operación del restaurante..." />;
  if (error) return (
    <main className="standalone-state">
      <ErrorState message={error} onRetry={() => void refresh()} />
      <button className="button button-ghost" onClick={() => void signOut()}>Cerrar sesión y volver al acceso</button>
    </main>
  );
  if (!context) return <Navigate to="/login" replace />;
  const routes = posRoutes(context);
  const fallback = <Navigate to={routes.home || "/"} replace />;
  const settingsHome = routes.settings && <section className="page-stack"><h1>Configuración</h1><Link className="button button-secondary" to={routes.settings}>{routes.settings.endsWith("/miembros") ? "Miembros y permisos" : "Datos de sucursal"}</Link></section>;
  const home = routes.dashboard ? <DashboardPage /> : routes.home === "/" && routes.settings
    ? (location.state?.settingsClosed ? settingsHome : <Navigate to={routes.settings} replace />)
    : routes.home ? fallback : <h1>Aún no tienes permisos</h1>;
  return (
    <Shell>
      <Suspense fallback={<LoadingState label="Abriendo el módulo..." />}>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/descargar-app" element={<DownloadAppPage />} />
          <Route path="/pedidos" element={routes.orders ? <OrdersPage /> : fallback} />
          <Route path="/delivery" element={routes.delivery ? <DeliveryPage /> : fallback} />
          <Route path="/catalogo" element={routes.menu ? <CatalogPage /> : fallback} />
          <Route path="/disponibilidad" element={routes.availability ? <InventoryPage /> : fallback} />
          <Route path="/inventario" element={<Navigate to="/disponibilidad" replace />} />
          <Route path="/caja" element={routes.cash ? <CashPage /> : fallback} />
          <Route path="/configuracion/:seccion?" element={routes.settings ? <SettingsWorkspace /> : fallback} />
          <Route path="*" element={fallback} />
        </Routes>
      </Suspense>
    </Shell>
  );
}

export function App() {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState label="Verificando tu sesión..." />;
  return (
    <Suspense fallback={<LoadingState label="Abriendo el módulo..." />}><Routes>
      <Route path="/tienda/:slug" element={<PublicStorePage />} />
      <Route path="/reservar/:slug" element={<PublicReservationPage />} />
      <Route path="/invitacion" element={<InvitationPage />} />
      <Route path="/activar-dispositivo" element={<ActivateDevicePage />} />
      <Route path="/acceso-pin" element={<DevicePinPage />} />
      <Route path="/recuperar-contrasena" element={<PasswordRecoveryPage />} />
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/*" element={user ? <TenantProvider key={user.id}><ProtectedApp /></TenantProvider> : <Navigate to={localStorage.getItem("impulsa.authMode") === "device" ? "/acceso-pin" : "/login"} replace />} />
    </Routes></Suspense>
  );
}
