import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderReceipts } from "./OrderReceipts";
import type { OrderDetail } from "../types";

vi.mock("./fiscalReceiptPrinter", () => ({
  loadFiscalReceiptPrinter: async () => ({ branchId: 6, printerName: null, paperWidth: 80, copies: 1, printLanguage: "pixel" }),
  printFiscalReceipt: vi.fn(),
}));
vi.mock("./FiscalPdfPages", () => ({ FiscalPdfPages: () => <section aria-label="Vista del PDF del comprobante" /> }));
const state = vi.hoisted(() => ({ role: "owner", management: true, sales: true, pilot: true, branch: 6, business: 6,
  pilotBranch: 6, commercial: undefined as boolean | undefined, enabled: true, regime: "RMT", environment: "production", invoiceSeries: true, print: vi.fn(), api: vi.fn(), pdf: vi.fn(), save: vi.fn() }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ user: { id: "member" } }) }));
vi.mock("../lib/tenant", () => ({ useTenant: () => ({ context: { role: state.role, fiscal_pilot_enabled: state.pilot,
  fiscal_pilot_branch_id: state.pilotBranch, fiscal_commercial_enabled: state.commercial, fiscal_branch_id: 7, branches: [{ id: 6 }, { id: 7 }], branch_ids: [6,7],
  fiscal_sales_enabled: state.sales, fiscal_management_enabled: state.management, business: { id: state.business } }, branch: { id: state.branch } }) }));
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: state.api, readFiscalPdf: state.pdf, readFiscalThermal: state.pdf, downloadFiscalBlob: state.save }));
const order = { id: 123, business_id: 6, branch_id: 6 } as OrderDetail;
const doc = { id: "documento", document_type: "01", local_status: "accepted", series: "F001", number: 1,
  environment: "production", total: "35.00", order_id: 123, snapshot: {}, artifacts: [{ id: "pdf80", kind: "pdf", format: "ticket80mm", media_type: "application/pdf" }], faults: [], notes: [] };
function view() {
  return render(<OrderReceipts order={order} disabled={false} onPrint={state.print}>{({ print, history }) => <>
    {print || <button onClick={state.print}>Imprimir pedido</button>}{history}</>}</OrderReceipts>);
}
beforeEach(() => {
  Object.assign(state, { role: "owner", management: true, sales: true, pilot: true, branch: 6, business: 6, pilotBranch: 6, enabled: true, regime: "RMT", environment: "production", invoiceSeries: true });
  state.commercial = undefined;
  localStorage.setItem("impulsa.authMode", "device");
  state.print.mockReset();
  state.pdf.mockReset().mockResolvedValue(new Blob(["%PDF-ticket"], { type: "application/pdf" }));
  state.save.mockReset();
  state.api.mockReset().mockImplementation(async (path: string) => path.startsWith("/documents?")
    ? { items: [doc] }
    : { configured: true, production_enabled: state.enabled, issuer: { environment: state.environment, tax_regime: state.regime, verified_at: "2026-01-05",
      series: [{ document_type: "01", series: "F901", enabled: state.invoiceSeries }, { document_type: "03", series: "B901", enabled: true }] } });
});
afterEach(() => { cleanup(); localStorage.clear(); });

describe("Impresión y emisión por sucursal", () => {
  it.each([
    { regime: "NRUS", environment: "production", hasF: true, boleta: true, factura: false },
    { regime: "RMT", environment: "production", hasF: false, boleta: true, factura: false },
    { regime: "RER", environment: "production", hasF: true, boleta: true, factura: true },
    { regime: "GENERAL", environment: "development", hasF: true, boleta: false, factura: false },
  ])("ofrece solo las opciones de caja comercial de $regime en $environment con serie F $hasF", async row => {
    Object.assign(state, { commercial: true, pilot: false, regime: row.regime, environment: row.environment, invoiceSeries: row.hasF });
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Opciones de impresión" }));
    await waitFor(() => expect(screen.queryByText("Consultando el acceso fiscal del pedido…")).toBeNull());
    expect(!!screen.queryByRole("menuitem", { name: "Boleta" })).toBe(row.boleta);
    expect(!!screen.queryByRole("menuitem", { name: "Factura" })).toBe(row.factura);
  });
  it("transfiere una sola espera activa entre historial y diálogo", async () => {
    const normal = state.api.getMockImplementation()!;
    const queued = { ...doc, local_status: "queued", artifacts: [], print_wait_supported: true };
    const signals: AbortSignal[] = [];
    let peak = 0;
    state.api.mockImplementation((path, options) => {
      if (path === "/documents?order_id=123") return Promise.resolve({ items: [queued] });
      if (path === "/documents/documento/wait-for-print") {
        signals.push(options.signal);
        peak = Math.max(peak, signals.filter(signal => !signal.aborted).length);
        return new Promise(() => {});
      }
      return normal(path, options);
    });
    const rendered = view();
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Factura F001/ }));
    await waitFor(() => expect(signals).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    await waitFor(() => expect(signals).toHaveLength(3));
    expect(peak).toBe(1);
    rendered.unmount(); expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(state.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });
  it.each([["01", "F001"], ["03", "B001"]])("muestra el estado y el aviso SOAP de %s solo al consultar los archivos fiscales", async (type, series) => {
    state.commercial = true;
    const normal = state.api.getMockImplementation()!;
    const message = "No tiene el perfil para enviar comprobantes electronicos - Detalle: Rejected by policy.";
    const pending = { ...doc, document_type: type, series, local_status: "pending", provider_status: "PENDIENTE", pos_thermal_available: true,
      faults: [{ faultcode: { _text: "soap-env:Client.0111" }, faultstring: { _text: message } }], notes: ["Observación del emisor"] };
    state.api.mockImplementation((path, options) => path === "/documents?order_id=123" ? Promise.resolve({ items: [pending] })
      : path === "/documents/documento" ? Promise.resolve(pending) : normal(path, options));
    view();
    const row = await screen.findByRole("button", { name: new RegExp(`${series}-00000001`) });
    expect(row).not.toHaveTextContent("Pendiente de respuesta");
    expect(row).toHaveTextContent("Listo para imprimir");
    fireEvent.click(row);
    const preview = within(await screen.findByRole("region", { name: "Vista previa del comprobante" }));
    expect(preview.queryByText(/Pendiente de respuesta|0111|Observación del emisor/)).toBeNull();
    expect(await preview.findByText("Listo para imprimir")).toBeVisible();
    expect(preview.getAllByRole("button").map(item => item.textContent)).toEqual(["Imprimir", "Guardar"]);
    expect(preview.getByRole("button", { name: "Imprimir" })).toBeEnabled();
    fireEvent.click(preview.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(state.save).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    fireEvent.click(screen.getByRole("button", { name: "Estado y archivos fiscales" }));
    const details = within(await screen.findByRole("region", { name: "Estado del comprobante" }));
    expect(details.getByText("Pendiente de respuesta")).toBeVisible();
    expect(details.getByRole("alert")).toHaveTextContent(`soap-env:Client.0111 · ${message}`);
    expect(details.getByText("Observación del emisor")).toBeVisible();
    expect(state.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });
  it("mantiene el seguimiento al cerrar el diálogo y abre el comprobante listo sin recargar el pedido", async () => {
    const previous = state.api.getMockImplementation()!;
    const queued = { ...doc, local_status: "queued", artifacts: [] };
    state.api.mockImplementation((path, options) => path === "/documents?order_id=123" ? Promise.resolve({ items: [queued] })
      : path === "/documents/documento" ? Promise.resolve({ ...doc, provider_status: "ACEPTADO", pos_thermal_available: true }) : previous(path, options));
    view();
    const history = await screen.findByRole("region", { name: "Comprobantes del pedido" });
    fireEvent.click(within(history).getByRole("button", { name: /Factura F001/ }));
    expect(screen.getByRole("region", { name: "Vista previa del comprobante" })).toBeVisible();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(within(history).getByText(/Listo para imprimir/)).toBeVisible();
      expect(within(history).queryByText("Aceptado")).toBeNull();
      const reads = state.api.mock.calls.length;
      fireEvent.click(within(history).getByRole("button", { name: /Factura F001/ }));
      await act(async () => {});
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      expect(state.api).toHaveBeenCalledTimes(reads);
      expect(state.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it.each(["fuera del piloto", "otra sucursal", "otro negocio", "cajero sin permiso", "superadmin sin membresía", "sesión de ensayo", "sucursal sin verificar"])("mantiene el POS habitual en %s", scenario => {
    if (scenario === "fuera del piloto") state.pilot = false;
    if (scenario === "otra sucursal") state.branch = 3;
    if (scenario === "otro negocio") state.business = 91;
    if (scenario === "cajero sin permiso") { state.role = "cashier"; state.sales = false; state.management = false; }
    if (scenario === "superadmin sin membresía") { state.role = "superadmin"; state.sales = false; state.management = false; }
    if (scenario === "sesión de ensayo") localStorage.setItem("impulsa.authMode", "dev");
    if (scenario === "sucursal sin verificar") state.pilotBranch = 0;
    view();
    fireEvent.click(screen.getByRole("button", { name: "Imprimir pedido" }));
    expect(state.print).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Opciones de impresión")).not.toBeInTheDocument();
    expect(state.api).not.toHaveBeenCalled();
  });
  it.each([
    { role: "owner", mode: "supabase", management: true },
    { role: "administrator", mode: "supabase", management: false },
    { role: "cashier", mode: "device", management: false },
    { role: "cashier", mode: "supabase", management: false },
  ])("ofrece boleta, factura y reimpresión de un comprobante aceptado para $role por $mode", async ({ role, mode, management }) => {
    state.role = role; state.management = management;
    localStorage.setItem("impulsa.authMode", mode);
    view();
    const action = await screen.findByRole("button", { name: "Imprimir nota de venta" }, { timeout: 5000 });
    fireEvent.click(action);
    expect(state.print).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    expect(await screen.findByRole("menuitem", { name: "Boleta" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Factura" })).toBeVisible();
    expect(state.api).toHaveBeenCalledWith(management ? "/settings" : "/sales-profile");
    if (!management) expect(state.api).not.toHaveBeenCalledWith("/settings");
    fireEvent.click(screen.getByRole("button", { name: /Factura F001-00000001/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(state.pdf).toHaveBeenCalledOnce();
    expect(state.save).toHaveBeenCalledOnce();
    expect(state.api.mock.calls.some(([path, options]) => path === "/documents" || options?.method === "POST")).toBe(false);
    expect(screen.queryByRole("button", { name: /Nota de crédito/ })).toBeNull();
  });
  it("ofrece boleta y factura con perfil verificado de Desarrollo y permiso de caja", async () => {
    state.environment = "development";
    state.enabled = false;
    state.management = false;
    view();
    await screen.findByText("Factura F001-00000001");
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    expect(await screen.findByRole("menuitem", { name: "Boleta" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Factura" })).toBeVisible();
    expect(state.api).toHaveBeenCalledWith("/sales-profile");
  });
  it.each(["NRUS", "serie F desactivada", "ambiente diferente"])("respeta %s al abrir el menú de caja", async scenario => {
    state.management = false;
    if (scenario === "NRUS") state.regime = "NRUS";
    if (scenario === "serie F desactivada") state.invoiceSeries = false;
    if (scenario === "ambiente diferente") state.environment = "development";
    view();
    await screen.findByText("Factura F001-00000001");
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    if (scenario === "ambiente diferente") {
      expect(await screen.findByText("La emisión en producción está pausada.")).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Boleta" })).toBeNull();
    } else {
      expect(await screen.findByRole("menuitem", { name: "Boleta" })).toBeVisible();
    }
    expect(screen.queryByRole("menuitem", { name: "Factura" })).toBeNull();
  });
  it.each(["prefijo incorrecto", "dos series activas"])("omite una factura con %s al actualizar la ficha al abrir el menú", async scenario => {
    view();
    await screen.findByText("Factura F001-00000001");
    const series = [{ document_type: "03", series: "B901", enabled: true },
      { document_type: "01", series: scenario === "prefijo incorrecto" ? "B123" : "F123", enabled: true }];
    if (scenario === "dos series activas") series.push({ document_type: "01", series: "F124", enabled: true });
    state.api.mockResolvedValueOnce({ configured: true, production_enabled: true, issuer: {
      environment: "production", tax_regime: "RMT", verified_at: "2026-02-01", series,
    } });
    fireEvent.keyDown(screen.getByRole("button", { name: "Opciones de impresión" }), { key: "ArrowDown" });
    expect(await screen.findByRole("menuitem", { name: "Boleta" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Factura" })).toBeNull();
    expect(state.api.mock.calls.filter(([path]) => path === "/settings")).toHaveLength(2);
    expect(state.api.mock.calls.filter(([path]) => path === "/documents?order_id=123")).toHaveLength(1);
  });
  it("mantiene la impresión ordinaria si la API deniega el acceso fiscal al pedido de otra caja", async () => {
    const usual = state.api.getMockImplementation()!;
    state.management = false;
    state.api.mockImplementation(path => path === "/documents?order_id=123" ? Promise.reject(new Error("Pedido no disponible.")) : usual(path));
    view();
    await screen.findByText("Pedido no disponible.");
    fireEvent.click(screen.getByRole("button", { name: "Opciones de impresión" }));
    expect(screen.getByRole("menuitem", { name: "Nota de venta" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Boleta" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Factura" })).toBeNull();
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
