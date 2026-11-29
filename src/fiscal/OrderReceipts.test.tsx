import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderReceipts } from "./OrderReceipts";
import type { OrderDetail } from "../types";

const state = vi.hoisted(() => ({ role: "owner", delegated: false, pilot: true, branch: 6,
  deviceBranch: 6, enabled: true, print: vi.fn(), api: vi.fn() }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ user: { id: "member" } }) }));
vi.mock("../lib/tenant", () => ({ useTenant: () => ({ context: { role: state.role, fiscal_pilot_enabled: state.pilot,
  fiscal_pilot_branch_id: state.deviceBranch, fiscal_sales_enabled: state.delegated, business: { id: 6 } }, branch: { id: state.branch } }) }));
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: state.api }));
const order = { id: 123, business_id: 6, branch_id: 6 } as OrderDetail;
const doc = { id: "documento", document_type: "01", local_status: "accepted", series: "F001", number: 1,
  environment: "production", snapshot: {}, artifacts: [], faults: [], notes: [] };
function view() {
  return render(<OrderReceipts order={order} disabled={false} onPrint={state.print}>{({ print, history }) => <>
    {print || <button onClick={state.print}>Imprimir pedido</button>}{history}</>}</OrderReceipts>);
}
beforeEach(() => {
  Object.assign(state, { role: "owner", delegated: false, pilot: true, branch: 6, deviceBranch: 6, enabled: true });
  localStorage.setItem("impulsa.authMode", "device");
  state.print.mockReset();
  state.api.mockReset().mockImplementation(async (path: string) => path.startsWith("/documents?")
    ? { items: [doc] }
    : { configured: true, production_enabled: state.enabled, issuer: { environment: "production", tax_regime: "RMT", verified_at: "2026-01-05" } });
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("Impresión y emisión por sucursal", () => {
  it.each(["fuera del piloto", "otra sucursal", "cajero sin permiso", "correo", "sucursal sin verificar"])("mantiene el POS habitual en %s", scenario => {
    if (scenario === "fuera del piloto") state.pilot = false;
    if (scenario === "otra sucursal") state.branch = 3;
    if (scenario === "cajero sin permiso") state.role = "cashier";
    if (scenario === "correo") localStorage.setItem("impulsa.authMode", "email");
    if (scenario === "sucursal sin verificar") state.deviceBranch = 0;
    view();
    fireEvent.click(screen.getByRole("button", { name: "Imprimir pedido" }));
    expect(state.print).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Opciones de impresión")).not.toBeInTheDocument();
    expect(state.api).not.toHaveBeenCalled();
  });
  it.each(["owner", "cashier"])("conserva la impresión de la nota y ofrece boleta y factura para %s autorizado", async role => {
    state.role = role; state.delegated = role === "cashier";
    view();
    const action = await screen.findByRole("button", { name: "Imprimir nota de venta" }, { timeout: 5000 });
    fireEvent.click(action);
    expect(state.print).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    expect(await screen.findByRole("menuitem", { name: "Boleta" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Factura" })).toBeVisible();
    expect(state.api).toHaveBeenCalledWith(role === "owner" ? "/settings" : "/sales-profile");
    expect(screen.queryByRole("button", { name: /Nota de crédito/ })).toBeNull();
  });
  it("conserva el historial al pausar las emisiones", async () => {
    state.enabled = false;
    view();
    await screen.findByText("Factura F001-00000001");
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    expect(await screen.findByText(/emisión en producción está pausada/)).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Boleta" })).toBeNull();
    await waitFor(() => expect(state.api.mock.calls.every(([, options]) => !options)).toBe(true));
  });
});
