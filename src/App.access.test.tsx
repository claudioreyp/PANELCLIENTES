import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import type { DeviceSession } from "./lib/device-access";

const access = vi.hoisted(() => ({
  user: { id: "staff" } as { id: string } | null,
  session: vi.fn<() => Promise<DeviceSession>>(),
}));

const tenant = vi.hoisted(() => ({
  context: {
    role: "owner",
    roles: [] as string[],
    business: { modules: { pos: true, cash: true, inventory: true, tables: true, kds: true, delivery: true } },
  },
}));
vi.mock("./lib/auth", () => ({ useAuth: () => ({ user: access.user, loading: false }) }));
vi.mock("./lib/device-access", async original => ({
  ...await original<typeof import("./lib/device-access")>(),
  getDeviceSession: access.session,
}));
vi.mock("./lib/tenant", () => ({ useTenant: () => tenant, TenantProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("./components/Shell", () => ({ Shell: ({ children }: { children: ReactNode }) => children }));
vi.mock("./lib/route-chunks", () => ({
  loadOrdersRoute: async () => ({ OrdersPage: () => <p>Pedidos habilitados</p> }),
  loadDashboardRoute: async () => ({ DashboardPage: () => <p>Reportes habilitados</p> }),
  loadCatalogRoute: async () => ({ CatalogPage: () => <p>Menú habilitado</p> }),
  loadOperationsRoute: async () => ({
    InventoryPage: () => <p>Disponibilidad habilitada</p>,
    CashPage: () => <p>Caja habilitada</p>,
    DeliveryPage: () => <p>Repartos habilitados</p>,
  }),
}));
vi.mock("./components/SettingsWorkspace", () => ({ SettingsWorkspace: () => <p>Configuración habilitada</p> }));

function Location() {
  return <output>{useLocation().pathname}</output>;
}
beforeEach(() => {
  tenant.context.roles = [];
  tenant.context.business.modules.kds = true;
  access.user = { id: "staff" };
  access.session.mockReset().mockResolvedValue({ linked: false, user: null });
  localStorage.clear();
});
afterEach(cleanup);

it.each([
  { roles: ["kitchen"], from: "/caja", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["waiter"], from: "/catalogo", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["cashier"], from: "/agente-whatsapp", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["waiter"], from: "/agente-whatsapp", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["dispatcher"], from: "/agente-whatsapp", path: "/delivery", content: "Repartos habilitados" },
  { roles: ["waiter"], from: "/configuracion/cajas", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["dispatcher"], from: "/configuracion/cajas", path: "/delivery", content: "Repartos habilitados" },
  { roles: ["cashier"], from: "/configuracion/cajas", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["cashier"], from: "/caja", path: "/caja", content: "Caja habilitada" },
  { roles: ["administrator"], from: "/configuracion/cajas", path: "/configuracion/cajas", content: "Configuración habilitada" },
  { roles: ["sales_analyst"], from: "/pedidos", path: "/", content: "Reportes habilitados" },
  { roles: ["sales_analyst", "menu_manager"], from: "/catalogo", path: "/catalogo", content: "Menú habilitado" },
  { roles: ["branch_manager"], from: "/pedidos", path: "/configuracion/sucursal", content: "Configuración habilitada" },
  { roles: ["members_manager"], from: "/caja", path: "/configuracion/miembros", content: "Configuración habilitada" },
  { roles: ["dispatcher"], from: "/", path: "/delivery", content: "Repartos habilitados" },
  { roles: [], from: "/pedidos", path: "/", content: "Aún no tienes permisos" },
])("checks $roles on direct navigation to $from", async ({ roles, from, path, content }) => {
  tenant.context.roles = roles;
  render(<MemoryRouter initialEntries={[from]}><Location /><App /></MemoryRouter>);
  expect(await screen.findByText(content)).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(path);
});

it("respects the paid KDS module on direct navigation by a cook", async () => {
  tenant.context.roles = ["kitchen"];
  tenant.context.business.modules.kds = false;
  render(<MemoryRouter initialEntries={["/pedidos"]}><App /></MemoryRouter>);
  expect(await screen.findByText("Disponibilidad habilitada")).toBeVisible();
});

it.each(["/", "/login", "/acceso-pin"])("offers email access on an unlinked device at %s despite a saved device preference", async path => {
  access.user = null;
  localStorage.setItem("impulsa.authMode", "device");
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  expect(await screen.findByLabelText("Correo electrónico")).toBeVisible();
  expect(screen.getByLabelText("Contraseña")).toBeVisible();
  expect(screen.getByRole("link", { name: /Olvidaste tu contraseña/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: /PIN|código/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("group", { name: /Teclado PIN/ })).not.toBeInTheDocument();
});

it.each(["/", "/login"])("opens the linked device keypad at %s and lets the operator select email and return", async path => {
  access.user = null;
  access.session.mockResolvedValue({ linked: true, branch_name: "Sala central", user: null });
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
  expect(screen.getByText("Sala central")).toBeVisible();
  const emailLink = screen.getByRole("link", { name: /iniciar sesión con correo electrónico/i });
  expect(emailLink).toHaveAttribute("href", "/login?metodo=correo");
  fireEvent.click(emailLink);
  expect(await screen.findByLabelText("Correo electrónico")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: /volver al acceso por pin/i }));
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
});

it("keeps email available when the device session cannot be checked", async () => {
  access.user = null;
  access.session.mockRejectedValue(new TypeError("Sin conexión"));
  render(<MemoryRouter initialEntries={["/login"]}><App /></MemoryRouter>);
  expect(await screen.findByLabelText("Correo electrónico")).toBeVisible();
  expect(screen.queryByRole("link", { name: /volver al acceso por pin/i })).not.toBeInTheDocument();
});

it("preserves email typed during a slow device check and offers the keypad once pairing is confirmed", async () => {
  access.user = null;
  let confirmLink!: (session: DeviceSession) => void;
  access.session.mockImplementation(() => new Promise(resolve => { confirmLink = resolve; }));
  vi.useFakeTimers();
  try {
    render(<MemoryRouter initialEntries={["/login"]}><App /></MemoryRouter>);
    await act(() => vi.advanceTimersByTimeAsync(5100));
    const field = screen.getByLabelText("Correo electrónico");
    fireEvent.change(field, { target: { value: "admin@example.test" } });
    await act(async () => { confirmLink({ linked: true, branch_name: "Sala", user: null }); });
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue("admin@example.test");
    expect(screen.getByRole("link", { name: /volver al acceso por pin/i })).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("offers a retry on a PIN deep link if pairing cannot be checked", async () => {
  access.user = null;
  access.session.mockRejectedValueOnce(new Error("Sin red")).mockResolvedValue({ linked: true, user: null });
  render(<MemoryRouter initialEntries={["/acceso-pin"]}><App /></MemoryRouter>);
  const retry = await screen.findByRole("button", { name: /reintentar/i });
  expect(screen.getByRole("link", { name: /iniciar sesión con correo electrónico/i })).toHaveAttribute("href", "/login?metodo=correo");
  fireEvent.click(retry);
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
});
