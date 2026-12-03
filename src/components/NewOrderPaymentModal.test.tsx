import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import type { Branch } from "../types";
import { NewOrderPaymentModal } from "./NewOrderPaymentModal";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
const branch = { id: 1, business_id: 1, accepted_payment_methods: ["cash", "yape"] } as Branch;
beforeEach(() => { vi.mocked(api).mockResolvedValue([]); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("new order payment deferral", () => {
  it("forces pending-delivery saving without a payment method or cash reads", async () => {
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal branch={branch} total={20} busy={false} forceDeferredPayment onClose={vi.fn()} onConfirm={onConfirm} />);
    expect(screen.getByRole("checkbox")).toBeChecked(); expect(screen.getByRole("checkbox")).toBeDisabled();
    expect(screen.getByRole("note")).toHaveTextContent("Agrega un costo de envío para poder cobrar al momento.");
    expect(screen.getByText("Importe de los productos. El envío está por cotizar.")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument(); expect(api).not.toHaveBeenCalled();
    const save = screen.getByRole("button", { name: "Guardar sin cobrar" });
    await waitFor(() => expect(save).toHaveFocus()); fireEvent.click(save);
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ deferPayment: true, mode: null, plan: { payments: [], change: 0, error: null } });
  });

  it("keeps ordinary checkout and cash change unchanged without the scoped option", async () => {
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal branch={branch} total={20} busy={false} onClose={vi.fn()} onConfirm={onConfirm} />);
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2)); expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.queryByRole("note")).not.toBeInTheDocument(); fireEvent.click(screen.getByRole("radio", { name: /Efectivo/ }));
    fireEvent.change(screen.getByLabelText("Cantidad recibida"), { target: { value: "25" } }); fireEvent.click(screen.getByRole("button", { name: /Cobrar/ }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ deferPayment: false, mode: "cash", plan: { payments: [{ method: "cash", amount: 20, cashReceived: 25 }], change: 5, error: null } });
  });

  it("keeps ordinary optional deferral and its existing action", async () => {
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal branch={branch} total={20} busy={false} onClose={vi.fn()} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Enviar a cocina" }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ deferPayment: true, mode: null, plan: { payments: [], change: 0, error: null } });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  });

  it("hides a previously selected payment when the shipping quote becomes pending", async () => {
    const onConfirm = vi.fn(); const props = { branch, total: 20, busy: false, onClose: vi.fn(), onConfirm };
    const view = render(<NewOrderPaymentModal {...props} />);
    fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
    view.rerender(<NewOrderPaymentModal {...props} forceDeferredPayment />);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: "Guardar sin cobrar" }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ deferPayment: true, mode: null, plan: { payments: [], change: 0, error: null } });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
  });
});

it("assigns digital payments to the chosen authorized register even without an open cash session", async () => {
  vi.mocked(api).mockImplementation(async path => path.includes("/registers?") ? [{ id: 2, name: "Sala", active: true }, { id: 3, name: "Bar", active: true }, { id: 4, name: "Caja ajena", active: true }] : []);
  const onConfirm = vi.fn();
  render(<NewOrderPaymentModal branch={branch} total={20} busy={false} assignedRegisterIds={[2, 3]} onClose={vi.fn()} onConfirm={onConfirm} />);
  fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
  const select = await screen.findByRole("combobox", { name: "Caja del cobro" });
  await screen.findByRole("option", { name: "Sala" });
  expect(screen.queryByRole("option", { name: "Caja ajena" })).toBeNull();
  const pay = screen.getByRole("button", { name: /^Cobrar/ });
  expect(pay).toBeDisabled();
  fireEvent.change(select, { target: { value: "3" } }); fireEvent.click(pay);
  expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ registerId: 3, mode: "yape" }));
});

it.each(["cash", "plin"] as const)("retries the register reads and preserves the %s payment until confirmed", async method => {
  const register = { id: 3, name: "Caja principal", active: true };
  let finishRead!: (registers: typeof register[]) => void;
  vi.mocked(api)
    .mockRejectedValueOnce(new Error("Bad Gateway"))
    .mockResolvedValueOnce([])
    .mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }))
    .mockResolvedValueOnce([{ id: 5, register_id: 3, status: "open" }]);
  const onConfirm = vi.fn();
  render(<NewOrderPaymentModal branch={{ ...branch, accepted_payment_methods: ["cash", "plin"] }} total={3.5} busy={false} onClose={vi.fn()} onConfirm={onConfirm} />);
  const choice = screen.getByRole("radio", { name: method === "cash" ? /Efectivo/ : /Plin/ });
  fireEvent.click(choice);
  if (method === "cash") fireEvent.change(screen.getByLabelText("Cantidad recibida"), { target: { value: "5" } });
  const retry = await screen.findByRole("button", { name: "Reintentar consulta" });
  const pay = screen.getByRole("button", { name: /^Cobrar/ });
  expect(pay).toBeDisabled();
  fireEvent.click(retry);
  expect(pay).toBeDisabled();
  expect(choice).toBeChecked();
  expect(api).toHaveBeenCalledTimes(4);
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    "/cash/registers?branch_id=1", "/cash/sessions?branch_id=1&status=open",
    "/cash/registers?branch_id=1", "/cash/sessions?branch_id=1&status=open",
  ]);
  expect(vi.mocked(api).mock.calls.every(([, options]) => (options?.method ?? "GET") === "GET")).toBe(true);
  finishRead([register]);
  await waitFor(() => expect(pay).toBeEnabled());
  expect(onConfirm).not.toHaveBeenCalled();
  if (method === "cash") expect(screen.getByLabelText("Cantidad recibida")).toHaveValue(5);
  fireEvent.click(pay);
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    mode: method, registerId: 3, plan: expect.objectContaining({ payments: [expect.objectContaining({ method, amount: 3.5, cashSessionId: 5 })] }),
  }));
});

describe("table checkout register", () => {
  const sala = { id: 2, name: "Sala", active: true };
  const bar = { id: 3, name: "Bar", active: true };
  const props = { branch, total: 20, busy: false, tableCheckout: true, allowDeferredPayment: false, onClose: vi.fn() };

  it.each([
    { name: "the only assigned active register", assigned: [2, 4], fixed: null },
    { name: "the register that already received the bill", assigned: [2, 3], fixed: 2 },
  ])("uses $name without a selector", async ({ assigned, fixed }) => {
    vi.mocked(api).mockImplementation(async path => path.includes("/registers?")
      ? [sala, bar, { id: 4, name: "Archivada", active: false }] : []);
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal {...props} assignedRegisterIds={assigned} requiredRegisterId={fixed} onConfirm={onConfirm} />);
    await screen.findByText("Sala");
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Cobrar/ }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ registerId: 2, mode: "yape" }));
  });

  it("requires an explicit register above the methods and applies it to the entire split payment", async () => {
    vi.mocked(api).mockImplementation(async path => path.includes("/registers?") ? [sala, bar] : [
      { id: 20, register_id: 2, status: "open" }, { id: 30, register_id: 3, status: "open" },
    ]);
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal {...props} onConfirm={onConfirm} />);
    const select = await screen.findByRole("combobox", { name: "Caja del cobro" });
    const methods = screen.getByRole("group", { name: "Método de pago" });
    expect(select.compareDocumentPosition(methods) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(select).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: /Múltiples métodos/ }));
    fireEvent.change(screen.getByLabelText("Recibido en efectivo"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Cobrado con Yape"), { target: { value: "10" } });
    const pay = screen.getByRole("button", { name: /^Cobrar/ });
    expect(pay).toBeDisabled();
    fireEvent.change(select, { target: { value: "3" } });
    fireEvent.click(pay);
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({
      deferPayment: false, mode: "multiple", registerId: 3,
      plan: { change: 0, error: null, payments: [
        { method: "cash", amount: 10, cashReceived: 10, cashSessionId: 30 },
        { method: "yape", amount: 10, cashSessionId: 30 },
      ] },
    });
  });

  it.each([
    { fixed: null, assigned: [], message: "No tienes cajas disponibles en esta sucursal." },
    { fixed: 3, assigned: [2], message: "La caja asignada a esta cuenta no está disponible." },
  ])("blocks payment if the eligible register is unavailable ($message)", async ({ fixed, assigned, message }) => {
    vi.mocked(api).mockImplementation(async path => path.includes("/registers?") ? [sala, bar] : []);
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal {...props} requiredRegisterId={fixed} assignedRegisterIds={assigned} onConfirm={onConfirm} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
    expect(screen.getByRole("button", { name: /^Cobrar/ })).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("blocks payment while loading the register and after a failed read", async () => {
    let rejectRead!: (reason: Error) => void;
    vi.mocked(api).mockReturnValue(new Promise((_, reject) => { rejectRead = reject; }));
    const onConfirm = vi.fn();
    render(<NewOrderPaymentModal {...props} onConfirm={onConfirm} />);
    expect(screen.getByRole("status")).toHaveTextContent("Consultando cajas");
    fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
    const pay = screen.getByRole("button", { name: /^Cobrar/ });
    expect(pay).toBeDisabled();
    rejectRead(new Error("offline"));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudieron cargar las cajas.");
    expect(pay).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("retries with the same selected register and payment method", async () => {
    vi.mocked(api).mockImplementation(async path => path.includes("/registers?") ? [sala, bar] : []);
    const onConfirm = vi.fn();
    const view = render(<NewOrderPaymentModal {...props} onConfirm={onConfirm} />);
    const select = await screen.findByRole("combobox", { name: "Caja del cobro" });
    fireEvent.change(select, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("radio", { name: /Yape/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Cobrar/ }));
    view.rerender(<NewOrderPaymentModal {...props} recovering onConfirm={onConfirm} />);
    expect(select).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Yape/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar confirmación" }));
    expect(onConfirm.mock.calls).toHaveLength(2);
    expect(onConfirm.mock.calls[1]).toEqual(onConfirm.mock.calls[0]);
  });
});
