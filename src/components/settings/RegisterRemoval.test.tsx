import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RegistersSettings } from "./ResourceSettings";
import { SettingsStateProvider } from "./SettingsState";

const apiMock = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", async (original) => ({ ...await original<typeof import("../../lib/api")>(), api: apiMock }));

const principal = { id: 1, branch_id: 7, name: "Caja principal", is_default: true, active: true, version: 2, has_open_session: false };
const segunda = { ...principal, id: 2, name: "Caja 2", is_default: false, version: 3 };

function mockRegisters(sessionId: number | null) {
  const state = {
    role: "owner",
    branches: [{ id: 7 }],
    registers: [principal, { ...segunda, has_open_session: sessionId !== null }],
    preview: {
      register: { id: segunda.id, branch_id: segunda.branch_id, name: segunda.name, is_default: false },
      session_id: sessionId, version: sessionId === null ? 0 : 1,
      opening_fund: 0, has_cash_activity: false, has_card_activity: false,
      transfer_expected_amount: 0, pending_order_count: 0, pending_orders: [] as { id: number }[],
    },
    archiveFailures: 0,
    loseCloseResponse: false,
  };
  apiMock.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path === "/context") return { role: state.role, business: { id: 1 }, branches: state.branches };
    if (path === "/cash/registers?branch_id=7") return state.registers.map((item) => ({ ...item }));
    if (path === "/cash/registers/2/cut-preview") return { ...state.preview };
    if (path === `/cash/sessions/${sessionId}/close` && options?.method === "POST" && sessionId !== null) {
      state.preview = { ...state.preview, session_id: null, version: 0 };
      state.registers = state.registers.map((item) => item.id === 2 ? { ...item, has_open_session: false } : item);
      if (state.loseCloseResponse) throw new TypeError("Se perdió la respuesta al cerrar.");
      return { id: sessionId, status: "closed", declared_amount: JSON.parse(String(options.body)).declared_amount };
    }
    if (path === "/cash/registers/2" && options?.method === "DELETE") {
      if (state.archiveFailures > 0) {
        state.archiveFailures--;
        throw new TypeError("Se perdió la conexión.");
      }
      state.registers = state.registers.filter((item) => item.id !== 2);
      return { ...segunda, has_open_session: false, active: false, archived_at: "2026-12-04T01:00:00Z", version: 4 };
    }
    throw new Error(`Ruta inesperada: ${path}`);
  });
  return state;
}

function cashView(branchId = 7) {
  return <SettingsStateProvider enabled scopeKey={`1:${branchId}`} onRegistration={() => undefined}>
    <RegistersSettings branchId={branchId} />
  </SettingsStateProvider>;
}

async function menuFor(name: string) {
  const label = await screen.findByText(name, { selector: "strong" });
  const row = label.closest(".settings-resource-row");
  if (!(row instanceof HTMLElement)) throw new Error("No se encontró la fila de la caja");
  fireEvent.click(within(row).getByRole("button", { name: "Abrir acciones" }));
  return within(row).getByRole("menuitem", { name: /Eliminar/ });
}

async function openRemoval() {
  fireEvent.click(await menuFor("Caja 2"));
  return within(await screen.findByRole("alertdialog", { name: /Eliminar caja/i }));
}

function writes() {
  return apiMock.mock.calls.filter(([, options]) => options?.method && options.method !== "GET");
}

describe("cash register removal", () => {
  beforeEach(() => { apiMock.mockReset(); });
  afterEach(cleanup);

  it("archives a closed second register only after confirmation and keeps the primary register", async () => {
    mockRegisters(null);
    render(cashView());
    const dialog = await openRemoval();
    const confirm = await dialog.findByRole("button", { name: "Eliminar" });
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(writes()).toHaveLength(0);
    expect(dialog.queryByLabelText(/efectivo contado/i)).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(writes().map(([path, options]) => [path, options.method])).toEqual([["/cash/registers/2", "DELETE"]]);
    expect(JSON.parse(writes()[0][1].body)).toEqual({ expected_version: segunda.version });
    expect(await screen.findByText("Caja principal", { selector: "strong" })).toBeVisible();
    expect(screen.queryByText("Caja 2", { selector: "strong" })).toBeNull();
  });

  it.each([true, false])("protects the default and last register (another active register: %s)", async (hasOther) => {
    const state = mockRegisters(null);
    if (!hasOther) state.registers = [{ ...principal, is_default: false }];
    render(cashView());
    const menu = await menuFor("Caja principal");
    expect(menu).toBeDisabled();
    expect(menu).toHaveTextContent(hasOther ? /predeterminada/i : /al menos una/i);
    fireEvent.click(menu);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it("cancels an open register removal without closing or archiving", async () => {
    mockRegisters(82);
    render(cashView());
    const dialog = await openRemoval();
    const cash = await dialog.findByLabelText(/efectivo contado/i);
    fireEvent.change(cash, { target: { value: "7" } });
    fireEvent.click(dialog.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it.each([0, 13.5])("uses the explicitly counted amount %s before archiving the selected register", async (amount) => {
    const state = mockRegisters(82);
    state.preview.opening_fund = amount;
    state.preview.has_cash_activity = amount > 0;
    render(cashView());
    const dialog = await openRemoval();
    const cash = await dialog.findByLabelText(/efectivo contado/i);
    const confirm = dialog.getByRole("button", { name: "Cerrar y eliminar" });
    expect(confirm).toBeDisabled();
    fireEvent.change(cash, { target: { value: String(amount) } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(writes().map(([path, options]) => [path, options.method])).toEqual([
      ["/cash/sessions/82/close", "POST"], ["/cash/registers/2", "DELETE"],
    ]);
    expect(JSON.parse(writes()[0][1].body)).toMatchObject({ declared_amount: amount });
  });

  it.each([
    { version: 3 },
    { has_card_activity: true },
    { transfer_expected_amount: 18 },
    { pending_order_count: 1, pending_orders: [{ id: 45 }] },
  ])("stops a final close when the period needs attention: %j", async (changes) => {
    const state = mockRegisters(82);
    Object.assign(state.preview, changes);
    render(cashView());
    const dialog = await openRemoval();
    expect(await dialog.findByText(/corte habitual|cuentas pendientes/i)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Cerrar y eliminar" })).toBeDisabled();
    expect(writes()).toHaveLength(0);
  });

  it("does not close a replacement period that opened before confirmation", async () => {
    const state = mockRegisters(82);
    render(cashView());
    const dialog = await openRemoval();
    fireEvent.change(await dialog.findByLabelText(/efectivo contado/i), { target: { value: "0" } });
    state.preview.session_id = 99;
    fireEvent.click(dialog.getByRole("button", { name: "Cerrar y eliminar" }));
    await waitFor(() => expect(apiMock.mock.calls.filter(([path]) => path === "/cash/registers/2/cut-preview").length).toBeGreaterThan(1));
    expect(writes()).toHaveLength(0);
  });

  it.each(["cashier", "different branch"])("does not start closing after access changes to %s", async (access) => {
    const state = mockRegisters(82);
    render(cashView());
    const dialog = await openRemoval();
    fireEvent.change(await dialog.findByLabelText(/efectivo contado/i), { target: { value: "0" } });
    if (access === "cashier") state.role = "cashier";
    else state.branches = [{ id: 8 }];
    fireEvent.click(dialog.getByRole("button", { name: "Cerrar y eliminar" }));
    expect(await dialog.findByRole("alert")).toBeVisible();
    expect(writes()).toHaveLength(0);
  });

  it.each(["archive failed", "close response lost"])("retries only the archive after a partial failure: %s", async (failure) => {
    const state = mockRegisters(82);
    if (failure === "archive failed") state.archiveFailures = 1;
    else state.loseCloseResponse = true;
    render(cashView());
    const dialog = await openRemoval();
    fireEvent.change(await dialog.findByLabelText(/efectivo contado/i), { target: { value: "0" } });
    fireEvent.click(dialog.getByRole("button", { name: "Cerrar y eliminar" }));
    expect(await dialog.findByText(/la caja se cerró/i)).toBeVisible();
    const retry = await dialog.findByRole("button", { name: /^(Eliminar|Reintentar eliminación)$/i });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const paths = writes().map(([path]) => path);
    expect(paths.filter((path) => path.endsWith("/close"))).toEqual(["/cash/sessions/82/close"]);
    expect(paths.at(-1)).toBe("/cash/registers/2");
    if (failure === "archive failed") {
      const attempts = writes().filter(([, options]) => options.method === "DELETE");
      expect(attempts).toHaveLength(2);
      expect(attempts[0][1].idempotencyKey).toBeTruthy();
      expect(attempts[1][1].idempotencyKey).toBe(attempts[0][1].idempotencyKey);
    }
  });

  it("does not continue to archive after switching branch while the close is in flight", async () => {
    mockRegisters(82);
    const original = apiMock.getMockImplementation()!;
    let finish!: (result: unknown) => void;
    apiMock.mockImplementation((path, options) => {
      if (path === "/cash/sessions/82/close") return new Promise((resolve) => { finish = resolve; });
      if (path === "/cash/registers?branch_id=8") return Promise.resolve([]);
      return original(path, options);
    });
    const view = render(cashView());
    const dialog = await openRemoval();
    fireEvent.change(await dialog.findByLabelText(/efectivo contado/i), { target: { value: "0" } });
    fireEvent.click(dialog.getByRole("button", { name: "Cerrar y eliminar" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    view.rerender(cashView(8));
    await act(async () => { finish({ id: 82, status: "closed", declared_amount: 0 }); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes().map(([path]) => path)).toEqual(["/cash/sessions/82/close"]);
  });
});
