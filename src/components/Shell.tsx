import {
  Archive,
  Banknote,
  BookOpenText,
  ClipboardList,
  Download,
  Home,
  MessageSquareText,
  LayoutDashboard,
  LogOut,
  Menu,
  PackageOpen,
  Settings,
  Truck,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { posRoutes, staffAccess } from "../lib/staff-access";
import { useTenant } from "../lib/tenant";
import { useDialogSurface } from "../lib/dialog";
import { PrintNotifications } from "./PrintNotifications";
import { OrderVoiceAlerts } from "./OrderVoiceAlerts";
import { useAppInstallation } from "../lib/use-app-installation";
import { preloadRoute } from "../lib/route-chunks";
import "../pages/download-app.css";

const MOBILE_NAV_QUERY = "(max-width: 900px)";

export function Shell({ children, canChangeAccount }: { children: ReactNode; canChangeAccount?: () => boolean }) {
  const installation = useAppInstallation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_NAV_QUERY).matches);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarId = useId();
  const { signOut, user } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const { context, branch, selectBranch, switchingBranch, branchSwitchError } = useTenant();
  const location = useLocation();
  const [menuLocation, setMenuLocation] = useState(location.key);
  const mobileMenuOpen = isMobile && menuOpen && menuLocation === location.key;
  const sidebarRef = useDialogSurface(() => setMenuOpen(false), { enabled: mobileMenuOpen });
  const access = staffAccess(context);
  const routes = posRoutes(context);
  const navigation = [
    { to: "/", label: "Inicio", icon: Home, end: true, visible: routes.dashboard },
    { to: "/pedidos", label: "Pedidos", icon: ClipboardList, visible: routes.orders },
    { to: "/delivery", label: "Repartos", icon: Truck, visible: routes.delivery },
    { to: "/catalogo", label: "Menú", icon: BookOpenText, visible: routes.menu },
    { to: "/caja", label: "Caja", icon: Banknote, visible: routes.cash },
    { to: "/disponibilidad", label: "Disponibilidad", icon: Archive, visible: routes.availability },
    { to: "/agente-whatsapp", label: "Agente de WhatsApp", icon: MessageSquareText, visible: access.admin },
  ];

  useEffect(() => {
    document.body.classList.add("pos-operational");
    return () => document.body.classList.remove("pos-operational");
  }, []);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.key]);

  useEffect(() => {
    const media = window.matchMedia(MOBILE_NAV_QUERY);
    function updateViewport() {
      setIsMobile(media.matches);
      setMenuOpen(false);
      const active = document.activeElement;
      if (media.matches && sidebarRef.current?.contains(active)) menuButtonRef.current?.focus();
      else if (!media.matches && (active === menuButtonRef.current || active?.matches(".sidebar-close"))) {
        const navigationTarget = sidebarRef.current?.querySelector<HTMLElement>("nav a.active") || sidebarRef.current?.querySelector<HTMLElement>("nav a");
        navigationTarget?.focus();
      }
    }
    media.addEventListener("change", updateViewport);
    return () => media.removeEventListener("change", updateViewport);
  }, [sidebarRef]);

  async function exitSession() {
    if (canChangeAccount && !canChangeAccount()) return;
    setSigningOut(true);
    setSignOutError("");
    try {
      await signOut();
    } catch {
      setSignOutError("No se pudo cerrar la sesión. Revisa tu conexión y vuelve a intentarlo.");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="app-shell">
      <aside ref={sidebarRef} id={sidebarId} className={`sidebar ${mobileMenuOpen ? "sidebar-open" : ""}`} inert={isMobile && !mobileMenuOpen} aria-hidden={isMobile && !mobileMenuOpen ? true : undefined} role={mobileMenuOpen ? "dialog" : undefined} aria-modal={mobileMenuOpen ? true : undefined} aria-label={mobileMenuOpen ? "Menú principal" : undefined} tabIndex={-1}>
        <div className="brand-block">
          <div className="brand-mark"><img src="/icons/escalar-icon-v1-192.png" alt="" width={32} height={32} /></div>
          <div><strong>Escalar AI POS</strong><span>{context?.business.name || "Restaurante"}</span></div>
          <button className="icon-button sidebar-close" data-dialog-initial-focus aria-label="Cerrar menú" onClick={() => setMenuOpen(false)}><X /></button>
        </div>
        <label className="sidebar-branch-picker">
          <span>Sucursal</span>
          <div><PackageOpen /><select value={branch?.id || ""} disabled={switchingBranch} onChange={(event) => {
            if (!canChangeAccount || canChangeAccount()) selectBranch(Number(event.target.value));
          }}>
            {context?.branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></div>
        </label>
        {branchSwitchError && <p className="form-error" role="alert">{branchSwitchError}</p>}
        <nav>
          {navigation.filter(item => item.visible).map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} onMouseEnter={() => preloadRoute(to)} onFocus={() => preloadRoute(to)} onClick={() => setMenuOpen(false)}>
              <Icon /><span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          {routes.settings && <NavLink className="settings-launch-button" to={routes.settings} state={{ settingsFrom: `${location.pathname}${location.search}${location.hash}` }} onClick={() => setMenuOpen(false)}><Settings /><span>Configuración</span></NavLink>}
          <div className="user-chip"><span>{user?.email?.slice(0, 1).toUpperCase()}</span><div><strong>{user?.email}</strong><small>Sesión segura</small></div></div>
          {signOutError && <p className="form-error" role="alert">{signOutError}</p>}
          <button className="logout-button" disabled={signingOut} onClick={() => void exitSession()}><LogOut /> {signingOut ? "Cerrando sesión..." : "Salir"}</button>
        </div>
      </aside>
      {mobileMenuOpen && <button className="sidebar-scrim" tabIndex={-1} onClick={() => setMenuOpen(false)} aria-label="Cerrar menú" />}
      <div className="workspace" inert={mobileMenuOpen}>
        <header className="topbar">
          <button ref={menuButtonRef} className="icon-button mobile-menu" aria-label="Abrir menú" aria-expanded={mobileMenuOpen} aria-controls={sidebarId} onClick={(event) => { event.currentTarget.focus(); setMenuLocation(location.key); setMenuOpen(true); }}><Menu /></button>
          <div className="restaurant-title">
            <span className="live-dot" />
            <div><strong>{context?.business.name || "Restaurante"}</strong><small>{branch?.name || "Sucursal"}</small></div>
          </div>
          <div className="topbar-actions">
            {branch && branch.id > 0 && user && context && context.business.id > 0 && context.business.modules?.pos && access.orders && <OrderVoiceAlerts key={`${user.id}:${context.business.id}:${branch.id}`} businessId={context.business.id} branchId={branch.id} />}
            <div className="topbar-product"><LayoutDashboard /><span>Operación en línea</span></div>
            {installation.status !== "installed" && <NavLink className="install-app-link" to="/descargar-app"><span>Instalar app</span><Download aria-hidden="true" /></NavLink>}
          </div>
        </header>
        <main className="main-content">{children}</main>
      </div>
      {routes.orders && access.tables && branch && user && <PrintNotifications key={`${user.id}:${context?.business.id}:${branch.id}`} branchId={branch.id} businessId={context?.business.id} automatic={access.orders} />}
    </div>
  );
}
