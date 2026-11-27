import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";

const tenant = vi.hoisted(() => ({
  context: {
    role: "owner",
    roles: [] as string[],
    business: { modules: { pos: true, cash: true, inventory: true, tables: true, kds: true, delivery: true } },
  },
}));
vi.mock("./lib/auth", () => ({ useAuth: () => ({ user: { id: "staff" }, loading: false }) }));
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
beforeEach(() => { tenant.context.roles = []; tenant.context.business.modules.kds = true; });
afterEach(cleanup);

it.each([
  { roles: ["kitchen"], from: "/caja", path: "/pedidos", content: "Pedidos habilitados" },
  { roles: ["waiter"], from: "/catalogo", path: "/pedidos", content: "Pedidos habilitados" },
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
