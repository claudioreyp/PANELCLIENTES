import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { AuthProvider } from "./lib/auth";

const provider = vi.hoisted(() => ({
  signInWithPassword: vi.fn(), signOut: vi.fn(),
  getSession: async () => ({ data: { session: null } }),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
}));
vi.mock("./lib/supabase", () => ({ supabase: { auth: provider } }));
vi.mock("./lib/tenant", () => ({
  TenantProvider: ({ children }: { children: ReactNode }) => children,
  useTenant: () => ({ context: {
    role: "owner", branches: [], business: { id: 7, name: "Restaurante QA", modules: { pos: true } },
  } }),
}));
vi.mock("./lib/route-chunks", () => ({
  loadDashboardRoute: async () => ({ DashboardPage: () => <h1>Inicio del restaurante</h1> }),
}));

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it("signs an administrator in with email on a linked terminal, then returns to the keypad when they leave", async () => {
  localStorage.setItem("impulsa.authMode", "device");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const requests = vi.fn(async (url: string) => {
    if (!url.endsWith("/auth/devices/session")) throw new Error("Petición inesperada");
    return Response.json({ linked: true, business_id: 7, branch_id: 7, branch_name: "Sala", user: null });
  });
  vi.stubGlobal("fetch", requests);
  const admin = { id: "qa-admin", email: "admin@example.test" };
  provider.signInWithPassword.mockResolvedValue({ data: { user: admin, session: { access_token: "test-session" } }, error: null });
  provider.signOut.mockResolvedValue({ error: null });

  render(<MemoryRouter initialEntries={["/"]}><AuthProvider><App /></AuthProvider></MemoryRouter>);
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: /iniciar sesión con correo electrónico/i }));
  fireEvent.change(await screen.findByLabelText("Correo electrónico"), { target: { value: admin.email } });
  fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "contraseña-de-prueba" } });
  fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
  expect(await screen.findByRole("heading", { name: "Inicio del restaurante" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Configuración" })).toBeVisible();
  expect(screen.getByText(admin.email)).toBeVisible();
  expect(provider.signInWithPassword).toHaveBeenCalledWith({ email: admin.email, password: "contraseña-de-prueba" });
  expect(localStorage.getItem("impulsa.authMode")).toBe("supabase");

  fireEvent.click(screen.getByRole("button", { name: "Salir" }));
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
  expect(provider.signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(screen.queryByText(admin.email)).not.toBeInTheDocument();
});
