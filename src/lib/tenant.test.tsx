import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RestaurantContext } from "../types";
import { TenantProvider, useTenant } from "./tenant";
import { useTableZoneSession } from "./table-zone-session";

const { apiMock, signOutMock, authMock } = vi.hoisted(() => ({
  apiMock: vi.fn(),
  signOutMock: vi.fn(),
  authMock: { user: { id: "dev-owner" } as { id: string } | null },
}));

vi.mock("./api", () => ({
  api: apiMock,
  isUnauthorizedError: (value: unknown) => Boolean(
    value
    && typeof value === "object"
    && "status" in value
    && Number((value as { status?: unknown }).status) === 401,
  ),
}));

vi.mock("./auth", () => ({
  useAuth: () => ({
    user: authMock.user,
    signOut: signOutMock,
  }),
}));

const context: RestaurantContext = {
  business: {
    id: 1,
    slug: "pizza-house",
    name: "Pizza House",
    status: "active",
    plan: "starter",
    currency: "PEN",
    timezone: "America/Lima",
    modules: { pos: true },
  },
  branches: [{
    id: 1,
    business_id: 1,
    slug: "principal",
    name: "Sucursal principal",
    opening_hours: {},
    accepted_payment_methods: ["cash"],
    delivery_enabled: true,
    takeaway_enabled: true,
    delivery_fee: 0,
    active: true,
  }],
  role: "owner",
};

function Probe() {
  const tenant = useTenant();
  return (
    <div>
      <span>{tenant.loading ? "Cargando" : tenant.context?.business.name || "Sin contexto"}</span>
      {tenant.error && <span>{tenant.error}</span>}
      <button type="button" onClick={() => void tenant.refresh()}>Actualizar acceso</button>
    </div>
  );
}

function BranchProbe() {
  const { branch, context, selectBranch, branchSwitchError } = useTenant();
  return <><Probe /><output>{branch?.name || "Sin sucursal"} ({context?.branches.length ?? 0})</output>
    <button onClick={() => selectBranch(2)}>Usar La tiendita</button>
    {branchSwitchError && <p>{branchSwitchError}</p>}</>;
}

function ZoneProbe() {
  const session = useTableZoneSession();
  const [, setRevision] = useState(0);
  return <>
    <Probe />
    <output data-testid="remembered-zone">{session?.read(1, 1) ?? "none"}</output>
    <button type="button" onClick={() => { session?.select(1, 1, 52); setRevision((current) => current + 1); }}>Select terrace</button>
  </>;
}

describe("TenantProvider", () => {
  afterEach(cleanup);

  beforeEach(() => {
    apiMock.mockReset();
    signOutMock.mockReset();
    authMock.user = { id: "dev-owner" };
    localStorage.clear();
    sessionStorage.clear();
  });

  it("recovers automatically when the API becomes available after a network failure", async () => {
    const networkError = Object.assign(new Error("No pudimos conectar con el servidor del POS."), { status: 0 });
    apiMock.mockRejectedValueOnce(networkError).mockResolvedValueOnce(context);

    render(<TenantProvider><Probe /></TenantProvider>);

    expect(await screen.findByText(networkError.message)).toBeInTheDocument();
    expect(await screen.findByText("Pizza House", {}, { timeout: 2000 })).toBeInTheDocument();

    expect(apiMock).toHaveBeenCalledTimes(2);
  });

  it("reports a failed automatic logout after the server rejects the current identity", async () => {
    apiMock.mockRejectedValueOnce(Object.assign(new Error("Unauthorized"), { status: 401 }));
    signOutMock.mockRejectedValueOnce(new Error("Unavailable"));
    render(<TenantProvider><Probe /></TenantProvider>);
    expect(await screen.findByText(/No se pudo cerrar la sesión/)).toBeVisible();
    expect(screen.getByText("Sin contexto")).toBeVisible();
    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(signOutMock).toHaveBeenCalledWith("local");
  });

  it("does not retry HTTP errors automatically", async () => {
    const serverError = Object.assign(new Error("Error HTTP 500"), { status: 500 });
    apiMock.mockRejectedValueOnce(serverError);

    render(<TenantProvider><Probe /></TenantProvider>);
    expect(await screen.findByText(serverError.message)).toBeInTheDocument();

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 1200));
    });

    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it("opens the original authorized branch, then restores the account preference in a fresh tab", async () => {
    const store = { ...context.branches[0], id: 2, name: "La tiendita" };
    const branches = [store, ...context.branches];
    let preferred = 1;
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/context") return { ...context, branches, preferred_branch_id: preferred };
      if (path === "/context/preferred-branch/2") { preferred = 2; return; }
      throw new Error(path);
    });
    const view = render(<TenantProvider><BranchProbe /></TenantProvider>);
    expect(await screen.findByText("Sucursal principal (2)")).toBeVisible();
    fireEvent.click(screen.getByText("Usar La tiendita"));
    expect(await screen.findByText("La tiendita (2)")).toBeVisible();
    expect(apiMock).toHaveBeenCalledWith("/context/preferred-branch/2", { method: "PUT" });
    view.unmount();
    sessionStorage.clear();
    render(<TenantProvider><BranchProbe /></TenantProvider>);
    expect(await screen.findByText("La tiendita (2)")).toBeVisible();
    preferred = 1; // Another device switched. Refreshing permissions keeps this tab's active branch.
    fireEvent.click(screen.getByText("Actualizar acceso"));
    expect(await screen.findByText("La tiendita (2)")).toBeVisible();
    apiMock.mockResolvedValueOnce({ ...context, preferred_branch_id: 2 });
    fireEvent.click(screen.getByText("Actualizar acceso"));
    expect(await screen.findByText("Sucursal principal (1)")).toBeVisible();
  });

  it("keeps the visible scope when a branch switch cannot be confirmed", async () => {
    const branches = [{ ...context.branches[0], id: 2, name: "La tiendita" }, ...context.branches];
    apiMock.mockResolvedValueOnce({ ...context, branches }).mockRejectedValueOnce(new Error("Conexión perdida"));
    render(<TenantProvider><BranchProbe /></TenantProvider>);
    expect(await screen.findByText("Sucursal principal (2)")).toBeVisible();
    fireEvent.click(screen.getByText("Usar La tiendita"));
    expect(await screen.findByText("Conexión perdida")).toBeVisible();
    expect(sessionStorage.getItem("impulsa.branchId")).toBe("1");
  });

  it("drops the saved branch when assignments change and clears an empty scope", async () => {
    const branches = [...context.branches, { ...context.branches[0], id: 2, name: "Sucursal norte" }];
    sessionStorage.setItem("impulsa.branchId", "1");
    apiMock.mockResolvedValueOnce({ ...context, branches, branch_ids: [2] })
      .mockResolvedValueOnce({ ...context, branches, branch_ids: [] });
    render(<TenantProvider><BranchProbe /></TenantProvider>);
    expect(await screen.findByText("Sucursal norte (1)")).toBeVisible();
    expect(sessionStorage.getItem("impulsa.branchId")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Actualizar acceso" }));
    expect(await screen.findByText("Sin sucursal (0)")).toBeVisible();
    expect(sessionStorage.getItem("impulsa.branchId")).toBeNull();
  });

  it("stops repeated access invalidations, clears private context and permits explicit recovery", async () => {
    apiMock.mockResolvedValue(context);
    render(<TenantProvider><Probe /></TenantProvider>);
    await screen.findByText("Pizza House");

    await act(async () => window.dispatchEvent(new Event("pos:access-invalidated")));
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Pizza House")).toBeInTheDocument();

    await act(async () => window.dispatchEvent(new Event("pos:access-invalidated")));
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Sin contexto")).toBeInTheDocument();
    expect(screen.getByText(/No pudimos verificar los permisos/)).toBeInTheDocument();
    await act(async () => {
      for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("pos:access-invalidated"));
    });
    expect(apiMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Actualizar acceso" }));
    await screen.findByText("Pizza House");
    expect(apiMock).toHaveBeenCalledTimes(3);
  });

  it("coalesces simultaneous access failures while checking the current permissions", async () => {
    let resolveContext!: (next: RestaurantContext) => void;
    apiMock.mockResolvedValueOnce(context).mockImplementationOnce(() => new Promise<RestaurantContext>((resolve) => { resolveContext = resolve; }));
    render(<TenantProvider><Probe /></TenantProvider>);
    await screen.findByText("Pizza House");
    act(() => {
      for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("pos:access-invalidated"));
    });
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Cargando")).toBeInTheDocument();
    await act(async () => resolveContext(context));
    expect(screen.getByText("Pizza House")).toBeInTheDocument();
  });

  it.each([401, 403])("removes a previously loaded context when its recheck returns %i", async (status) => {
    apiMock.mockResolvedValueOnce(context).mockRejectedValueOnce(Object.assign(new Error("Acceso denegado"), { status }));
    render(<TenantProvider><Probe /></TenantProvider>);
    await screen.findByText("Pizza House");
    await act(async () => window.dispatchEvent(new Event("pos:access-invalidated")));
    expect(screen.queryByText("Pizza House")).not.toBeInTheDocument();
    expect(screen.getByText("Sin contexto")).toBeInTheDocument();
    expect(signOutMock).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  });

  it("keeps zone memory while children unmount and the same authenticated user refreshes", async () => {
    apiMock.mockResolvedValue(context);
    const view = render(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    fireEvent.click(screen.getByRole("button", { name: "Select terrace" }));
    view.rerender(<TenantProvider><Probe /></TenantProvider>);
    authMock.user = { id: "dev-owner" };
    view.rerender(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    expect(screen.getByTestId("remembered-zone")).toHaveTextContent("52");
    expect(Object.keys(sessionStorage).sort()).toEqual(["impulsa.branchId", "impulsa.businessId"]);
    expect(localStorage.length).toBe(0);
  });

  it("clears zone memory on logout, even when the same user logs back in", async () => {
    apiMock.mockResolvedValue(context);
    const view = render(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    fireEvent.click(screen.getByRole("button", { name: "Select terrace" }));
    authMock.user = null;
    view.rerender(<TenantProvider><ZoneProbe /></TenantProvider>);
    expect(screen.getByTestId("remembered-zone")).toHaveTextContent("none");
    authMock.user = { id: "dev-owner" };
    view.rerender(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    expect(screen.getByTestId("remembered-zone")).toHaveTextContent("none");
  });

  it("does not share zone memory with a different authenticated user", async () => {
    apiMock.mockResolvedValue(context);
    const view = render(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    fireEvent.click(screen.getByRole("button", { name: "Select terrace" }));
    authMock.user = { id: "other-owner" };
    view.rerender(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    expect(screen.getByTestId("remembered-zone")).toHaveTextContent("none");
  });

  it("discards zone memory when the tenant provider is unmounted", async () => {
    apiMock.mockResolvedValue(context);
    const view = render(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    fireEvent.click(screen.getByRole("button", { name: "Select terrace" }));
    view.unmount();
    render(<TenantProvider><ZoneProbe /></TenantProvider>);
    await screen.findByText("Pizza House");
    expect(screen.getByTestId("remembered-zone")).toHaveTextContent("none");
  });
});
