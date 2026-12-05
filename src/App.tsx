import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Shell } from "./components/Shell";
import { ErrorState, LoadingState } from "./components/ui";
import { useAuth } from "./lib/auth";
import { getDeviceSession, type DeviceSession } from "./lib/device-access";
import { TenantProvider, useTenant } from "./lib/tenant";
import { LoginPage } from "./pages/Login";
import { loadCatalogRoute, loadDashboardRoute, loadOperationsRoute, loadOrdersRoute } from "./lib/route-chunks";
import { posRoutes, staffAccess } from "./lib/staff-access";
import type { DirtyRegistration } from "./components/settings/SettingsState";
import { lazy, Suspense, useEffect, useState } from "react";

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
const WhatsAppAgentPage = lazy(() => import("./pages/WhatsAppAgentPage"));

function GuestAccess({ pin = false }: { pin?: boolean }) {
  const { search, state } = useLocation();
  const [session, setSession] = useState<DeviceSession | null>();
  const [emailFallback, setEmailFallback] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const finish = (result: DeviceSession | null) => {
      if (active) setSession(result);
      window.clearTimeout(timer);
    };
    // Keep an email form already on screen when a slow device lookup finishes.
    const timer = window.setTimeout(() => setEmailFallback(true), 5000);
    void getDeviceSession().then(finish, () => finish(null));
    return () => { active = false; window.clearTimeout(timer); };
  }, [attempt]);

  const emailRequested = new URLSearchParams(search).get("metodo") === "correo" || typeof state?.email === "string";
  const checking = <LoadingState label="Verificando el acceso del dispositivo..." />;
  if (pin) {
    if (session?.linked) return <DevicePinPage linkedSession={session} />;
    if (session?.linked === false) return <Navigate to="/login" state={state} replace />;
    return <main className="standalone-state">
      {session === undefined ? checking : <ErrorState message="No se pudo verificar el vínculo de este dispositivo." onRetry={() => {
        setSession(undefined);
        setAttempt((previous) => previous + 1);
      }} />}
      <Link className="password-recovery-link" to="/login?metodo=correo">Iniciar sesión con correo electrónico</Link>
    </main>;
  }
  if (emailRequested || emailFallback) return <LoginPage deviceLinked={session?.linked} />;
  if (session === undefined) return checking;
  if (session?.linked) return <Navigate to="/acceso-pin" state={state} replace />;
  return <LoginPage />;
}

function ProtectedApp() {
  const location = useLocation();
  const { context, loading, error, refresh } = useTenant();
  const { signOut } = useAuth();
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [agentDraft, setAgentDraft] = useState<DirtyRegistration>({ dirty: false, saving: false, save: null });
  if (loading) return <LoadingState label="Preparando la operación del restaurante..." />;
  if (error) return (
    <main className="standalone-state">
      <ErrorState message={error} onRetry={() => void refresh()} />
      <button className="button button-ghost" onClick={() => {
        setLogoutFailed(false);
        void signOut().catch(() => setLogoutFailed(true));
      }}>Cerrar sesión y volver al acceso</button>
      {logoutFailed && <p className="form-error" role="alert">No se pudo cerrar la sesión. Revisa tu conexión y vuelve a intentarlo.</p>}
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
    <Shell canChangeAccount={location.pathname.replace(/\/$/, "") === "/agente-whatsapp"
      ? () => !agentDraft.saving && (!agentDraft.dirty || window.confirm("¿Descartar los cambios sin guardar del agente?"))
      : undefined}>
      <Suspense fallback={<LoadingState label="Abriendo el módulo..." />}>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/descargar-app" element={<DownloadAppPage />} />
          <Route path="/pedidos" element={routes.orders ? <OrdersPage /> : fallback} />
          <Route path="/delivery" element={routes.delivery ? <DeliveryPage /> : fallback} />
          <Route path="/catalogo" element={routes.menu ? <CatalogPage /> : fallback} />
          <Route path="/agente-whatsapp" element={staffAccess(context).admin
            ? <WhatsAppAgentPage registration={agentDraft} onRegistration={setAgentDraft} /> : fallback} />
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
  const { user, loading, restoreError, retryRestore } = useAuth();
  if (loading) return <LoadingState label="Verificando tu sesión..." />;
  const retryAccess = restoreError && <main className="standalone-state"><ErrorState message={restoreError} onRetry={retryRestore} /></main>;
  return (
    <Suspense fallback={<LoadingState label="Abriendo el módulo..." />}><Routes>
      <Route path="/tienda/:slug" element={<PublicStorePage />} />
      <Route path="/reservar/:slug" element={<PublicReservationPage />} />
      <Route path="/invitacion" element={<InvitationPage />} />
      <Route path="/activar-dispositivo" element={<ActivateDevicePage />} />
      <Route path="/acceso-pin" element={retryAccess || (user ? <Navigate to="/" replace /> : <GuestAccess pin />)} />
      <Route path="/recuperar-contrasena" element={<PasswordRecoveryPage />} />
      <Route path="/login" element={retryAccess || (user ? <Navigate to="/" replace /> : <GuestAccess />)} />
      <Route path="/*" element={retryAccess || (user ? <TenantProvider key={user.id}><ProtectedApp /></TenantProvider> : <Navigate to="/login" replace />)} />
    </Routes></Suspense>
  );
}
