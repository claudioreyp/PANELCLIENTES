import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderDetail } from "../types";
import { FiscalEmissionDialog } from "./FiscalEmissionDialog";
import type { FiscalDocument, FiscalIssuer, FiscalPreview } from "./api";

vi.mock("./fiscalReceiptPrinter", () => ({
  loadFiscalReceiptPrinter: async () => ({ branchId: 6, printerName: null, paperWidth: 80, copies: 1, printLanguage: "pixel" }),
  printFiscalReceipt: vi.fn(),
}));
vi.mock("./FiscalPdfPages", () => ({ FiscalPdfPages: () => <section aria-label="Vista del PDF del comprobante" /> }));
const mocks = vi.hoisted(() => ({ api: vi.fn(), pdf: vi.fn(), artifact: vi.fn(), save: vi.fn() }));
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: mocks.api, readFiscalPdf: mocks.pdf, readFiscalThermal: mocks.pdf, downloadFiscalBlob: mocks.save, downloadFiscalArtifact: mocks.artifact }));
const issuer: FiscalIssuer = { environment: "mock", ruc: "20999999991", legal_name: "Emisor sintético", address: "Dirección de práctica", ubigeo: "150101", currency: "PEN", tax_regime: "GENERAL", verified_at: "2026-11-07", verification_note: "Perfil sintético", default_affectation: "10", default_tax_rate: "18.00", reduced_rate_verified: false, version: 1, series: [] };
const order = { id: 901, business_id: 6, branch_id: 6, version: 3, payment_status: "paid", remaining_amount: 0, delivery_fee_status: "final" } as OrderDetail;
const preview: FiscalPreview = { preview_hash: "server-hash", environment: "mock", emission_allowed: true, allowed_document_types: ["01", "03"], issues: [], snapshot: { order_id: 901, order_folio: 901, order_version: 3, document_type: "03", customer: { document_type: "DNI", document_number: "00123456" }, issuer, items: [{ order_item_id: 1, description: "Pizza de prueba", quantity: "1.0000", unit_price: "30.00", gross_amount: "30.00", discount: "0.00", net_amount: "25.42", tax_amount: "4.58", total: "30.00", affectation: "10", tax_rate: "18.00" }], subtotal: "30.00", discount: "0.00", delivery_fee: "0.00", taxable_base: "25.42", tax_amount: "4.58", total: "30.00", currency: "PEN", issued_at: "2026-11-07" } };
const accepted: FiscalDocument = { id: "local-document", order_id: 901, document_type: "03", series: "B001", number: "00000001", file_name: "synthetic", environment: "mock", local_status: "accepted", provider_status: "ACEPTADO", version: 1, total: "30.00", currency: "PEN", created_at: "2026-11-07", faults: [], notes: [], snapshot: preview.snapshot, artifacts: [{ id: "pdf", kind: "pdf", format: "ticket80mm", media_type: "application/pdf", download_url: "/api/v1/fiscal/documents/local-document/artifacts/pdf" }] };
beforeEach(() => {
  sessionStorage.clear(); mocks.api.mockReset(); mocks.pdf.mockReset().mockResolvedValue(new Blob(["%PDF-ticket"], { type: "application/pdf" })); mocks.save.mockReset(); mocks.artifact.mockReset();
  mocks.api.mockImplementation((path: string) => {
    if (path === "/settings") return Promise.resolve({ configured: true, issuer, production_enabled: false });
    if (path.startsWith("/documents?")) return Promise.resolve({ items: [] });
    if (path === "/identity-lookup") return Promise.resolve({ status: "not_found", source: "restaurant_history", source_date: null, name: null });
    if (path === "/previews") return Promise.resolve(preview);
    if (path === "/documents" || path === "/documents/local-document") return Promise.resolve(accepted);
    throw new Error(`Unexpected ${path}`);
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function view(type: "01" | "03" = "03", value = order, detailsOnly = false) { return render(<FiscalEmissionDialog detailsOnly={detailsOnly} order={value} type={type} scope="user:1:1" onClose={vi.fn()} onDocument={vi.fn()} />); }
async function prepare() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
  expect(screen.getByLabelText("Nombre del cliente (opcional)")).not.toBeRequired();
  fireEvent.change(screen.getByLabelText("Número de DNI"), { target: { value: "00123456" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
  await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
}

describe("Local fiscal emission", () => {
  it.each([
    { supported: false, shownAt: 15_300, reads: 17 },
    { supported: true, shownAt: 15_120, reads: 7 },
  ])("presenta el ticket al recibirlo con espera señalizada $supported, a los $shownAt ms", async ({ supported, shownAt, reads }) => {
    const normal = mocks.api.getMockImplementation()!;
    const queued = { ...accepted, local_status: "queued", provider_status: null, artifacts: [], print_wait_supported: supported };
    let start = 0;
    const requests: string[] = [];
    mocks.api.mockImplementation((path, options) => {
      if (path === "/documents") return Promise.resolve(queued);
      if (path.startsWith("/documents/local-document")) {
        expect(options.method).toBeUndefined();
        requests.push(path);
        const atServer = performance.now() - start + 150;
        const observedAt = path.endsWith("/wait-for-print") ? Math.max(atServer, Math.min(atServer + 2000, 14_970)) : atServer;
        const result = observedAt >= 14_970 ? { ...accepted, print_wait_supported: supported } : queued;
        return new Promise(resolve => setTimeout(() => resolve(result), observedAt - atServer + 300));
      }
      return normal(path, options);
    });
    try {
      view(); await prepare(); fireEvent.click(screen.getByRole("checkbox"));
      vi.useFakeTimers(); start = performance.now();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirmar emisión en práctica" })); });
      await act(async () => { await vi.advanceTimersByTimeAsync(shownAt - 1); });
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      expect(requests).toHaveLength(reads);
      expect(requests.every(path => path.endsWith("/wait-for-print") === supported)).toBe(true);
      expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1);
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it.each(["404", "sin espera"])("continúa con GET normal si el servidor de espera responde %s", async result => {
    vi.useFakeTimers();
    const queued = { ...accepted, local_status: "pending", provider_status: null, artifacts: [], print_wait_supported: true };
    const check = "/documents/local-document";
    mocks.api.mockReset();
    if (result === "404") mocks.api.mockRejectedValueOnce(Object.assign(new Error("No disponible"), { status: 404 }));
    else mocks.api.mockResolvedValueOnce(queued);
    mocks.api.mockResolvedValueOnce(accepted);
    try {
      render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" initialDocument={queued} onClose={vi.fn()} onDocument={vi.fn()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(599); });
      expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([check + "/wait-for-print"]);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(mocks.api.mock.calls.map(([path]) => path)).toEqual([check + "/wait-for-print", check]);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it("mide desde el clic válido hasta el primer cuadro imprimible y descarta el tiempo al reabrir", async () => {
    const url = window.location.href;
    window.history.replaceState(null, "", "/pedidos?medir=1");
    const queued = { ...accepted, local_status: "queued", provider_status: null, artifacts: [] };
    const normal = mocks.api.getMockImplementation()!;
    let reserve!: (result: FiscalDocument) => void;
    mocks.api.mockImplementation((path, options) => path === "/documents"
      ? new Promise<FiscalDocument>(resolve => { reserve = resolve; }) : normal(path, options));
    try {
      const first = view(); await prepare();
      const confirm = screen.getByRole("button", { name: "Confirmar emisión en práctica" });
      vi.useFakeTimers();
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      fireEvent.click(confirm);
      await advance(4000);
      fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(confirm); fireEvent.click(confirm);
      await advance(840);
      await act(async () => { reserve(queued); });
      expect(screen.queryByText(/Listo para imprimir ·/)).toBeNull();
      await advance(600);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      await advance(17);
      expect(screen.getByText(/Listo para imprimir ·/)).toHaveTextContent("· 1,5 s");
      await advance(6000);
      expect(screen.getByText(/Listo para imprimir ·/)).toHaveTextContent("· 1,5 s");
      first.unmount();
      render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" initialDocument={accepted}
        existingId={accepted.id} onClose={vi.fn()} onDocument={vi.fn()} />);
      await advance(32);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      expect(screen.queryByText(/Listo para imprimir ·/)).toBeNull();
      expect(mocks.api.mock.calls.filter(([path, options]) => path === "/documents" && options?.method === "POST")).toHaveLength(1);
    } finally { cleanup(); vi.useRealTimers(); window.history.replaceState(null, "", url); }
  });
  it.each(["/pedidos", "/pedidos?medir=0", "/caja?medir=1"])("mantiene la emisión habitual sin mostrar una medición en %s", async path => {
    const url = window.location.href;
    window.history.replaceState(null, "", path);
    try {
      view(); await prepare();
      fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Confirmar emisión en práctica" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled());
      await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
      expect(screen.queryByText(/Listo para imprimir ·/)).toBeNull();
      expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1);
    } finally { window.history.replaceState(null, "", url); }
  });
  it.each(["unknown", "manual_review", "reconciliation_required"])("detecta la aceptación posterior a %s leyendo el mismo comprobante", async status => {
    vi.useFakeTimers();
    const unresolved = { ...accepted, environment: "production", local_status: status, provider_status: null, artifacts: [] };
    const ready = { ...accepted, environment: "production", pos_thermal_available: true };
    const onDocument = vi.fn();
    mocks.api.mockReset().mockResolvedValueOnce(unresolved).mockResolvedValueOnce(ready);
    try {
      render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" initialDocument={unresolved}
        existingId={unresolved.id} onClose={vi.fn()} onDocument={onDocument} />);
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      await advance(11_999); expect(mocks.api).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
      await advance(1); expect(mocks.api).toHaveBeenCalledTimes(1);
      await advance(11_999); expect(mocks.api).toHaveBeenCalledTimes(1);
      await advance(1); expect(onDocument).toHaveBeenLastCalledWith(ready);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      expect(mocks.api.mock.calls.every(([path, options]) => path === "/documents/local-document" && !options.method)).toBe(true);
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it("retoma una aceptación a los dos minutos con consultas espaciadas y sin otra emisión", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const queued = { ...accepted, local_status: "pending", provider_status: null, artifacts: [] };
    const reads: number[] = [];
    mocks.api.mockImplementation(async (path, options) => {
      expect(path).toBe("/documents/local-document"); expect(options.method).toBeUndefined();
      reads.push(Date.now() - start);
      return reads[reads.length - 1] >= 130_000 ? accepted : { ...queued };
    });
    try {
      render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" initialDocument={queued}
        existingId={queued.id} onClose={vi.fn()} onDocument={vi.fn()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      const countAtTwoMinutes = reads.length;
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
      expect(reads).toHaveLength(countAtTwoMinutes);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(reads.at(-1)).toBe(132_000);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it("avisa con el primer térmico tras un fallo transitorio y no solapa consultas ni repite la emisión", async () => {
    vi.useFakeTimers();
    const queued = { ...accepted, local_status: "queued", provider_status: null, artifacts: [] };
    const preparing = { ...accepted, artifacts: [] };
    let complete!: (value: FiscalDocument) => void;
    mocks.api.mockReset().mockRejectedValueOnce(new Error("Interrupción"))
      .mockImplementationOnce(() => new Promise<FiscalDocument>(resolve => { complete = resolve; }))
      .mockResolvedValueOnce({ ...preparing, pos_thermal_available: true });
    try {
      render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" initialDocument={queued}
        existingId={queued.id} onClose={vi.fn()} onDocument={vi.fn()} />);
      const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      await advance(599); expect(mocks.api).not.toHaveBeenCalled();
      await advance(1); expect(mocks.api).toHaveBeenCalledTimes(1);
      await advance(600); expect(mocks.api).toHaveBeenCalledTimes(2);
      await advance(3000); expect(mocks.api).toHaveBeenCalledTimes(2);
      await act(async () => { complete(preparing); });
      expect(screen.getByRole("region", { name: "Vista previa del comprobante" })).toBeVisible();
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
      await advance(600);
      expect(screen.getByRole("button", { name: "Imprimir" })).toBeEnabled();
      expect(mocks.api.mock.calls.every(([path, options]) => path === "/documents/local-document" && !options.method)).toBe(true);
      await advance(2000); expect(mocks.api).toHaveBeenCalledTimes(3);
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it("actualiza una boleta abierta en pausa y habilita la confirmación sin emitirla", async () => {
    let enabled = false;
    const normal = mocks.api.getMockImplementation()!;
    const production = { ...issuer, environment: "production" as const, tax_regime: "RMT" as const };
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: production, production_enabled: enabled, production_preview_enabled: true });
      if (path === "/previews") return Promise.resolve({ ...preview, environment: "production", emission_allowed: enabled,
        issues: enabled ? [] : [{ code: "FISCAL_PILOT_PAUSED", message: "Emisión pausada" }], snapshot: { ...preview.snapshot, issuer: production } });
      return normal(path, options);
    });
    view();
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "00000001" } });
    const review = screen.getByRole("button", { name: "Revisar comprobante" });
    await waitFor(() => expect(review).toBeEnabled());
    fireEvent.click(review);
    const check = await screen.findByRole("checkbox", { name: /Revisé el cliente/ });
    expect(check).toBeDisabled();
    enabled = true;
    fireEvent.click(screen.getByRole("button", { name: "Actualizar estado de emisión" }));
    await waitFor(() => expect(check).toBeEnabled());
    const confirm = screen.getByRole("button", { name: "Confirmar emisión en producción" });
    expect(confirm).toBeDisabled();
    fireEvent.click(check);
    expect(confirm).toBeEnabled();
    const reviews = mocks.api.mock.calls.filter(([path]) => path === "/previews");
    expect(reviews).toHaveLength(2);
    expect(reviews[0][1].body).toEqual(reviews[1][1].body);
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });
  it("consulta un intento pendiente durante la pausa sin enviarlo de nuevo", async () => {
    sessionStorage.setItem("escalar.fiscal.intent:user:1:1:901", JSON.stringify({
      key: "pending-request", request: { order_id: 901, document_type: "01", preview_hash: "saved", customer: { document_type: "RUC", document_number: "20999999991" } },
    }));
    mocks.api.mockImplementation(async (path: string) => {
      if (path === "/settings") return { configured: true, production_enabled: false, production_preview_enabled: true, issuer: { ...issuer, environment: "production" } };
      if (path.startsWith("/documents?")) return { items: [] };
      throw new Error("Solo se esperaba una consulta del historial.");
    });
    view("01");
    const recover = await screen.findByRole("button", { name: "Recuperar resultado" });
    await waitFor(() => expect(recover).toBeEnabled());
    fireEvent.click(recover);
    expect(await screen.findByRole("alert")).toHaveTextContent("aún no figura");
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents?order_id=901")).toHaveLength(2);
    expect(mocks.api.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });
  it.each([{total: 700, anonymous: true}, {total: 700.01, anonymous: false}])("aplica al cajero comercial el límite de identificación de la boleta por S/ $total", async ({total, anonymous}) => {
    const normal = mocks.api.getMockImplementation()!;
    const currentIssuer = { ...issuer, environment: "production" as const, tax_regime: "NRUS" as const };
    mocks.api.mockImplementation(async (path, options) => {
      if (path === "/sales-profile") return { configured: true, issuer: currentIssuer, production_enabled: true };
      if (path === "/previews") return {...preview, environment: "production", snapshot: {...preview.snapshot, issuer: currentIssuer, customer: {}, total: total.toFixed(2)}};
      if (path === "/documents") return {...accepted, environment: "production"};
      return normal(path, options);
    });
    render(<FiscalEmissionDialog commercial delegated order={{...order, total, delivery_fee: 0}} type="03" scope="user:6:6" onClose={vi.fn()} onDocument={vi.fn()} />);
    const option = await screen.findByRole("option", {name: "Sin documento"});
    await waitFor(() => expect(screen.getByRole("combobox", {name: "Documento"})).toBeEnabled());
    expect(screen.getByRole("option", {name: "RUC"})).toBeDisabled();
    if (!anonymous) { expect(option).toBeDisabled(); return; }
    fireEvent.change(screen.getByRole("combobox", {name: "Documento"}), {target: {value: "none"}});
    const send = screen.getByRole("button", {name: "Emitir boleta en producción"});
    fireEvent.click(send); fireEvent.click(send);
    await waitFor(() => expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1));
    expect(JSON.parse(mocks.api.mock.calls.find(([path]) => path === "/previews")![1].body).customer).toEqual({});
    expect(mocks.api.mock.calls.some(([path]) => path === "/settings")).toBe(false);
  });

  it.each(["03", "01"] as const)("envía %s en producción con un clic explícito y un único correlativo", async type => {
    const normal = mocks.api.getMockImplementation()!;
    const production = { ...issuer, environment: "production" as const, tax_regime: "RMT" as const };
    const series = type === "03" ? "B001" : "F001";
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: production, production_enabled: true });
      if (path === "/previews") return Promise.resolve({ ...preview, environment: "production", snapshot: { ...preview.snapshot, document_type: type, issuer: production, customer: JSON.parse(options.body).customer } });
      if (path === "/documents") return Promise.resolve({ ...accepted, environment: "production", document_type: type, series });
      return normal(path, options);
    });
    view(type, { ...order, total: 30, delivery_fee: 0 });
    const issue = await screen.findByRole("button", { name: type === "03" ? "Emitir boleta en producción" : "Emitir factura en producción" });
    await waitFor(() => expect(issue).toBeEnabled());
    expect(screen.queryByRole("option", { name: "Sin documento" })).toBeNull();
    fireEvent.click(issue);
    expect(screen.getByRole("alert")).toHaveTextContent(type === "03" ? "8 dígitos" : "11 dígitos");
    fireEvent.change(screen.getByLabelText(type === "03" ? "Número de DNI" : "Número de RUC"), { target: { value: type === "03" ? "00000001" : "20100070970" } });
    fireEvent.change(screen.getByLabelText(type === "03" ? "Nombre del cliente (opcional)" : "Razón social (para la factura)"), { target: { value: "Cliente de prueba" } });
    fireEvent.submit(issue.closest("form")!);
    expect(screen.queryByText(/sin validez tributaria/i)).toBeNull();
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(0);
    fireEvent.click(issue);
    fireEvent.click(issue);
    expect(await screen.findByRole("region", { name: "Vista del PDF del comprobante" })).toBeVisible();
    expect(screen.getByText(`${type === "03" ? "Boleta" : "Factura"} ${series}-00000001`)).toBeVisible();
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1);
    expect(mocks.api.mock.calls.filter(([path]) => path === "/previews")).toHaveLength(1);
    expect(mocks.api.mock.calls.find(([path]) => path === "/documents")![1].idempotencyKey).toMatch(/^fiscal-/);
  });
  it("bloquea la emisión directa si el servidor cambia el total o pausa la venta", async () => {
    const production = { ...issuer, environment: "production" };
    let paused = false;
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: production, production_enabled: true });
      if (path === "/previews") return Promise.resolve({ ...preview, environment: "production", emission_allowed: !paused,
        issues: paused ? [{ message: "Emisión pausada" }] : [], snapshot: { ...preview.snapshot, issuer: production, total: "45.00" } });
      return normal(path, options);
    });
    view("03", { ...order, total: 30, delivery_fee: 0 });
    const issue = await screen.findByRole("button", { name: "Emitir boleta en producción" });
    fireEvent.change(screen.getByLabelText("Número de DNI"), { target: { value: "00000001" } });
    fireEvent.change(screen.getByLabelText("Nombre del cliente (opcional)"), { target: { value: "Cliente" } });
    fireEvent.click(issue);
    expect(await screen.findByRole("alert")).toHaveTextContent("El pedido o el emisor cambió");
    paused = true; fireEvent.click(screen.getByRole("button", { name: "Emitir boleta en producción" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Emisión pausada"));
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(0);
  });
  it.each([
    ["sunat_padron", "2026-11-28", "Padrón SUNAT del 28/11/2026"],
    ["apisunat", null, "Razón social consultada en APISUNAT."],
  ] as const)("uses the buyer name from %s in the invoice preview", async (source, source_date, message) => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/identity-lookup" ? Promise.resolve({
      status: "found", name: "Cliente de muestra S.A.C.", source, source_date,
    }) : normal(path, options));
    view("01");
    const doc = await screen.findByLabelText("Número de RUC");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "20100070970" } });
    const name = screen.getByLabelText("Razón social (para la factura)");
    await waitFor(() => expect(name).toHaveValue("Cliente de muestra S.A.C."));
    expect(screen.getByText(message)).toBeVisible();
    const lookup = mocks.api.mock.calls.find(([path]) => path === "/identity-lookup")!;
    expect(JSON.parse(lookup[1].body)).toEqual({ usage: "buyer", document_type: "RUC", document_number: "20100070970", order_id: 901 });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
    expect(JSON.parse(mocks.api.mock.calls.find(([path]) => path === "/previews")![1].body).customer.name).toBe("Cliente de muestra S.A.C.");
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });

  it.each([
    ["apisunat", "Nombre consultado en APISUNAT."],
    ["restaurant_history", "Nombre registrado en los comprobantes de esta sucursal."],
  ])("shows the source of the buyer name returned by %s", async (source, message) => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/identity-lookup"
      ? Promise.resolve({ status: "found", source, source_date: null, name: "Cliente de muestra" })
      : normal(path, options));
    view();
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "00123456" } });
    await screen.findByText(message);
    expect(screen.getByLabelText("Nombre del cliente (opcional)")).toHaveValue("Cliente de muestra");
    expect(mocks.api.mock.calls.filter(([path]) => path === "/identity-lookup")).toHaveLength(1);
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });

  it.each([
    ["not_found", "APISUNAT no devolvió un nombre para este DNI. Puedes escribirlo."],
    ["unavailable", "No se pudo consultar APISUNAT. Puedes escribir el nombre."],
  ])("keeps manual entry available when APISUNAT returns %s", async (status, message) => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/identity-lookup"
      ? Promise.resolve({ status, source: "apisunat", source_date: null, name: null })
      : normal(path, options));
    view();
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "00123456" } });
    await screen.findByText(message);
    const name = screen.getByLabelText("Nombre del cliente (opcional)");
    expect(name).toHaveValue("");
    fireEvent.change(name, { target: { value: "Cliente en caja" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
    expect(JSON.parse(mocks.api.mock.calls.find(([path]) => path === "/previews")![1].body).customer.name).toBe("Cliente en caja");
  });

  it("ignores old document lookups and preserves a name entered while its APISUNAT lookup was pending", async () => {
    const normal = mocks.api.getMockImplementation()!;
    const complete: Array<(name: string) => void> = [];
    mocks.api.mockImplementation((path, options) => path !== "/identity-lookup" ? normal(path, options)
      : new Promise(resolve => complete.push(name => resolve({ status: "found", source: "apisunat", source_date: null, name }))));
    view();
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "00000001" } });
    await waitFor(() => expect(complete).toHaveLength(1));
    fireEvent.change(doc, { target: { value: "00000002" } });
    await waitFor(() => expect(complete).toHaveLength(2));
    const name = screen.getByLabelText("Nombre del cliente (opcional)");
    fireEvent.change(name, { target: { value: "Nombre indicado en caja" } });
    complete[1]("Nombre del segundo DNI");
    await screen.findByText("Nombre del segundo DNI");
    complete[0]("Nombre del primer DNI");
    await waitFor(() => expect(name).toHaveValue("Nombre indicado en caja"));
    expect(screen.queryByText("Nombre del primer DNI")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Usar este nombre" }));
    expect(name).toHaveValue("Nombre del segundo DNI");
    fireEvent.change(screen.getByLabelText("Documento"), { target: { value: "RUC" } });
    expect(screen.getByLabelText("Razón social (opcional)")).toHaveValue("");
  });

  it.each([{ total: 700, requested: true }, { total: 700.01, requested: false }])("requires a named buyer for the boleta at $total (requested=$requested)", async ({ total, requested }) => {
    view("03", { ...order, total } as OrderDetail);
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    if (requested) fireEvent.click(screen.getByRole("checkbox", { name: /solicita una boleta a su nombre/ }));
    fireEvent.change(doc, { target: { value: "00000001" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
    expect(screen.getByLabelText("Nombre del cliente")).toBeRequired();
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Completa el nombre del cliente");
    fireEvent.change(screen.getByLabelText("Nombre del cliente"), { target: { value: "Comprador de prueba" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
    const data = JSON.parse(mocks.api.mock.calls.find(([path]) => path === "/previews")![1].body);
    expect(data.buyer_identification_requested).toBe(requested || undefined);
  });

  it.each([
    ["ambiguous", "Hay distintos nombres registrados"],
    ["unavailable", "Consulta no disponible"],
  ])("leaves a DNI editable after an %s lookup", async (status, hint) => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/identity-lookup"
      ? Promise.resolve({ status, source: "restaurant_history", name: null, source_date: null }) : normal(path, options));
    view();
    const doc = await screen.findByLabelText("Número de DNI");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "00000001" } });
    await screen.findByText(new RegExp(hint));
    const name = screen.getByLabelText("Nombre del cliente (opcional)");
    expect(name).toHaveValue("");
    fireEvent.change(name, { target: { value: "Nombre confirmado" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
    expect(JSON.parse(mocks.api.mock.calls.find(([path]) => path === "/previews")![1].body).customer.name).toBe("Nombre confirmado");
  });

  it.each(["07", "08"] as const)("preserves original and independent idempotency when recovering note %s", async type => {
    let lost = true;
    const note = { ...accepted, id: `note-${type}`, document_type: type, series: type === "07" ? "BC01" : "BD01", snapshot: { ...preview.snapshot, document_type: type, original_document_id: accepted.id } };
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => {
      if (path === "/documents") return lost ? (lost = false, Promise.reject(new Error("Respuesta perdida"))) : Promise.resolve(note);
      if (path === "/previews") return Promise.resolve({ ...preview, snapshot: note.snapshot });
      return normal(path, options);
    });
    const props = { order, type, scope: "user:1:1", original: accepted, onClose: vi.fn(), onDocument: vi.fn() };
    const rendered = render(<FiscalEmissionDialog {...props} />);
    await waitFor(() => expect(screen.getByLabelText("Motivo")).toBeEnabled());
    expect(screen.queryByLabelText("Número de DNI")).not.toBeInTheDocument();
    if (type === "07") expect(screen.getByLabelText("Importe de la nota (S/)")).toHaveAttribute("readonly");
    else fireEvent.change(screen.getByLabelText("Importe de la nota (S/)"), { target: { value: "5.00" } });
    fireEvent.change(screen.getByLabelText("Motivo"), { target: { value: "Ajuste sintético autorizado" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar emisión en práctica" }));
    await screen.findByRole("button", { name: "Recuperar resultado" });
    rendered.unmount(); render(<FiscalEmissionDialog {...props} />);
    const recover = await screen.findByRole("button", { name: "Recuperar resultado" });
    await waitFor(() => expect(recover).toBeEnabled()); fireEvent.click(recover);
    await screen.findByText(/Aceptado$/);
    const calls = mocks.api.mock.calls.filter(([path]) => path === "/documents");
    expect(calls).toHaveLength(2);
    expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
    expect(calls[0][1].body).toBe(calls[1][1].body);
    expect(JSON.parse(calls[0][1].body)).toMatchObject({ document_type: type, original_document_id: accepted.id, customer: accepted.snapshot.customer, reason_code: type === "07" ? "01" : "02", adjustment_amount: type === "07" ? "30.00" : "5.00" });
    expect(sessionStorage.getItem("escalar.fiscal.intent:user:1:1:901")).toBeNull();
  });

  it("downloads XML and CDR through the same authenticated artifact action", async () => {
    const complete = { ...accepted, artifacts: [...accepted.artifacts, ...["xml", "cdr"].map(kind => ({ id: kind, kind, format: "", media_type: "application/zip", download_url: "local" }))] };
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path.startsWith("/documents?") ? Promise.resolve({ items: [complete] }) : normal(path, options));
    view("03", order, true);
    const xml = await screen.findByRole("button", { name: "Descargar XML" }); fireEvent.click(xml);
    await waitFor(() => expect(mocks.artifact).toHaveBeenCalledWith(complete, "xml"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Descargar CDR" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Descargar CDR" }));
    await waitFor(() => expect(mocks.artifact).toHaveBeenCalledWith(complete, "cdr"));
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });

  it.each([
    ["mock", true], ["development", true], ["development", false],
  ] as const)("reviews a Nuevo RUS boleta without a tax breakdown in %s (supported: %s)", async (environment, supported) => {
    const normal = mocks.api.getMockImplementation()!;
    const nrus = { ...issuer, tax_regime: "NRUS", environment };
    const issues = supported ? [] : [{ code: "CONTRACT_UNVERIFIED", message: "Esta variante del comprobante está pendiente de verificación." }];
    const snapshot = {
      ...preview.snapshot, issuer: nrus, taxable_base: "30.00", tax_amount: "0.00",
      items: preview.snapshot.items.map(item => ({ ...item, net_amount: item.total, tax_amount: "0.00", affectation: null, tax_rate: null })),
    };
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: nrus });
      if (path === "/previews") return Promise.resolve({ ...preview, environment, issues, emission_allowed: supported, snapshot });
      if (path === "/documents") return Promise.resolve({ ...accepted, environment, snapshot });
      return normal(path, options);
    });
    view(); await prepare();
    expect(screen.getByText("Total", { exact: true })).toBeVisible();
    expect(screen.queryByText("Base imponible")).toBeNull();
    expect(screen.queryByText("IGV", { exact: true })).toBeNull();
    const confirm = screen.getByRole("button", { name: /Confirmar emisión/ });
    expect(confirm).toBeDisabled();
    if (!supported) {
      expect(screen.getByText(issues[0].message)).toBeVisible();
      expect(screen.getByRole("checkbox")).toBeDisabled();
      expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
    } else {
      fireEvent.click(screen.getByRole("checkbox"));
      expect(confirm).toBeEnabled();
      fireEvent.click(confirm);
      await screen.findByRole("region", { name: "Vista del PDF del comprobante" });
      expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1);
    }
  });
  it("keeps the name optional for boleta, displays server totals and requires human confirmation", async () => {
    view(); await prepare();
    expect(screen.getByText("IGV", { exact: true })).toBeVisible();
    expect(screen.getByText(/× Pizza de prueba/)).toBeVisible();
    const confirm = screen.getByRole("button", { name: "Confirmar emisión en práctica" });
    expect(confirm).toBeDisabled();
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(confirm);
    await screen.findByRole("region", { name: "Vista del PDF del comprobante" });
    const call = mocks.api.mock.calls.find(([path]) => path === "/documents")!;
    expect(JSON.parse(call[1].body)).toEqual({ order_id: 901, expected_version: 3, document_type: "03", customer: { document_type: "DNI", document_number: "00123456" }, preview_hash: "server-hash" });
    expect(call[1].idempotencyKey).toMatch(/^fiscal-/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it.each(["mock", "development"] as const)("prepares an explicitly anonymous NRUS customer up to S/ 700 and recovers the same request in %s", async environment => {
    const nrus = { ...issuer, environment, tax_regime: "NRUS" as const };
    const snapshot = { ...preview.snapshot, issuer: nrus, customer: {}, total: "700.00", tax_amount: "0.00" };
    const normal = mocks.api.getMockImplementation()!;
    let first = true;
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: nrus });
      if (path === "/previews") return Promise.resolve({ ...preview, environment, snapshot });
      if (path === "/documents") {
        if (first) { first = false; return Promise.reject(new Error("Respuesta perdida")); }
        return Promise.resolve({ ...accepted, environment, snapshot, total: "700.00" });
      }
      return normal(path, options);
    });
    const sale = { ...order, total: environment === "mock" ? 700 : "700.00" } as OrderDetail;
    const firstView = view("03", sale);
    expect(await screen.findByRole("option", { name: "Sin documento" })).toBeEnabled();
    const select = screen.getByRole("combobox", { name: "Documento" });
    fireEvent.change(screen.getByLabelText("Número de DNI"), { target: { value: "00000001" } });
    fireEvent.change(screen.getByLabelText("Nombre del cliente (opcional)"), { target: { value: "Cliente anterior" } });
    fireEvent.change(screen.getByLabelText("Correo del cliente (opcional)"), { target: { value: "anterior@example.test" } });
    fireEvent.change(select, { target: { value: "none" } });
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.change(select, { target: { value: "DNI" } });
    expect(screen.getAllByRole("textbox").every(field => (field as HTMLInputElement).value === "")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Introduce 8 dígitos");
    expect(mocks.api.mock.calls.some(([path]) => path === "/previews")).toBe(false);
    fireEvent.change(select, { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    expect(await screen.findByText("Cliente sin documento")).toBeVisible();
    const previewRequest = mocks.api.mock.calls.find(([path]) => path === "/previews")!;
    expect(JSON.parse(previewRequest[1].body).customer).toEqual({});
    expect(screen.queryByText("IGV", { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: /Confirmar emisión/ }));
    await screen.findByRole("button", { name: "Recuperar resultado" });
    firstView.unmount(); view("03", sale);
    expect(await screen.findByText("Cliente sin documento")).toBeVisible();
    const recover = screen.getByRole("button", { name: "Recuperar resultado" });
    await waitFor(() => expect(recover).toBeEnabled()); fireEvent.click(recover);
    await screen.findByRole("region", { name: "Vista del PDF del comprobante" });
    const calls = mocks.api.mock.calls.filter(([path]) => path === "/documents");
    expect(calls).toHaveLength(2);
    expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
    expect(calls[0][1].body).toBe(calls[1][1].body);
    expect(JSON.parse(calls[1][1].body).customer).toEqual({});
  });

  it.each([
    ["NRUS", "03", 700.01], ["NRUS", "03", "700.01"], ["NRUS", "03", null], ["NRUS", "03", ""],
    ["NRUS", "01", 10], ["RMT", "03", 10], ["RMT", "01", 10],
  ] as const)("protects the identified customer flow under %s for %s and S/ %s", async (regime, type, total) => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/settings"
      ? Promise.resolve({ configured: true, issuer: { ...issuer, tax_regime: regime } }) : normal(path, options));
    view(type, { ...order, total } as OrderDetail);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Documento" })).toBeEnabled());
    const anon = screen.queryByRole("option", { name: "Sin documento" });
    if (regime === "NRUS" && type === "03") expect(anon).toBeDisabled();
    else expect(anon).toBeNull();
    expect(screen.getByRole("combobox", { name: "Documento" })).toHaveValue(type === "01" ? "RUC" : "DNI");
  });

  it("preserves the same local request and key after a lost response and remount", async () => {
    let lost = true;
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/documents" && lost ? (lost = false, Promise.reject(new TypeError("Conexión interrumpida"))) : normal(path, options));
    const rendered = view(); await prepare();
    fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Confirmar emisión en práctica" }));
    await screen.findByRole("button", { name: "Recuperar resultado" });
    const first = mocks.api.mock.calls.find(([path]) => path === "/documents")![1];
    rendered.unmount(); view();
    const recover = await screen.findByRole("button", { name: "Recuperar resultado" });
    await waitFor(() => expect(recover).toBeEnabled());
    expect(screen.getByText("DNI 00123456")).toBeVisible();
    fireEvent.click(recover);
    await screen.findByRole("region", { name: "Vista del PDF del comprobante" });
    const calls = mocks.api.mock.calls.filter(([path]) => path === "/documents");
    expect(calls).toHaveLength(2);
    expect(calls[1][1].idempotencyKey).toBe(first.idempotencyKey);
    expect(calls[1][1].body).toBe(first.body);
  });

  it("requires a legal name only when preparing a fiscal invoice", async () => {
    view("01"); await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
    expect(screen.getByRole("option", { name: "DNI" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Número de RUC"), { target: { value: "20999999991" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Completa la razón social");
    expect(mocks.api.mock.calls.some(([path]) => path === "/previews")).toBe(false);
  });

  it("recovers remaining files for an accepted document even when some PDFs already exist", async () => {
    const complete = { ...accepted, artifacts: [
      ...["A4", "A5", "ticket58mm", "ticket80mm"].map(format => ({ id: format, kind: "pdf", format, media_type: "application/pdf", download_url: "local" })),
      ...["xml", "cdr"].map(kind => ({ id: kind, kind, format: "", media_type: "application/zip", download_url: "local" })),
    ] };
    mocks.api.mockImplementation((path: string) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer });
      if (path.startsWith("/documents?")) return Promise.resolve({ items: [accepted] });
      if (path === "/documents/local-document/reconcile") return Promise.resolve(complete);
      throw new Error(`Unexpected ${path}`);
    });
    view("03", order, true);
    const refresh = await screen.findByRole("button", { name: "Comprobar estado" });
    fireEvent.click(refresh);
    expect(await screen.findByRole("button", { name: "Descargar CDR" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Descargar PDF original de práctica · Hoja A4" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Descargar PDF original de práctica · Hoja A5" })).toBeEnabled();
    expect(screen.queryByLabelText("Formato de impresión")).toBeNull();
    expect(mocks.api.mock.calls.filter(([path]) => path.endsWith("/reconcile"))).toHaveLength(1);
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });

  it("does not apply a late submission response to another order after the dialog closes", async () => {
    let finish!: (document: FiscalDocument) => void;
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/documents" ? new Promise<FiscalDocument>(resolve => { finish = resolve; }) : normal(path, options));
    const onDocument = vi.fn();
    const rendered = render(<FiscalEmissionDialog order={order} type="03" scope="user:1:1" onClose={vi.fn()} onDocument={onDocument} />);
    await prepare(); fireEvent.click(screen.getByRole("checkbox")); fireEvent.click(screen.getByRole("button", { name: "Confirmar emisión en práctica" }));
    await screen.findByText(/Registrando la emisión/);
    rendered.unmount(); finish(accepted);
    await waitFor(() => expect(sessionStorage.getItem("escalar.fiscal.intent:user:1:1:901")).toContain("local-document"));
    expect(onDocument).not.toHaveBeenCalled();
  });

  it("reconciles an unknown document without resending the fiscal request and retains its reconciliation key on failure", async () => {
    let attempt = 0;
    mocks.api.mockImplementation((path: string) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer });
      if (path.startsWith("/documents?")) return Promise.resolve({ items: [{ ...accepted, local_status: "unknown" }] });
      if (path === "/documents/local-document/reconcile") return ++attempt === 1 ? Promise.reject(new Error("Conexión interrumpida")) : Promise.resolve(accepted);
      throw new Error(`Unexpected ${path}`);
    });
    view("03", order, true); const check = await screen.findByRole("button", { name: "Comprobar estado" });
    fireEvent.click(check); await screen.findByRole("alert"); fireEvent.click(check); await screen.findByText(/Aceptado$/);
    const calls = mocks.api.mock.calls.filter(([path]) => path.endsWith("/reconcile"));
    expect(calls).toHaveLength(2);
    expect(calls[0][1].idempotencyKey).toBe(calls[1][1].idempotencyKey);
    expect(mocks.api.mock.calls.some(([path]) => path === "/documents")).toBe(false);
  });

  it.each(["pending_quote", "unpaid"])("blocks emission for %s without calling preview", async condition => {
    view("03", { ...order, ...(condition === "unpaid" ? { payment_status: "partial", remaining_amount: 1 } : { delivery_fee_status: "pending_quote" }) } as OrderDetail);
    await waitFor(() => expect(screen.queryByText(/Comprobando el estado fiscal/)).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeDisabled();
    expect(mocks.api.mock.calls.some(([path]) => path === "/previews")).toBe(false);
  });

  it.each(["pending", "unknown", "rejected", "exception", "manual_review"])("shows %s without allowing PDF download", async status => {
    mocks.api.mockImplementation((path: string) => path === "/settings" ? Promise.resolve({ configured: true, issuer }) : Promise.resolve({ items: [{ ...accepted, local_status: status }] }));
    view(); await screen.findByRole("region", { name: "Vista previa del comprobante" });
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Descargar PDF/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar emisión en práctica" })).not.toBeInTheDocument();
  });
});
