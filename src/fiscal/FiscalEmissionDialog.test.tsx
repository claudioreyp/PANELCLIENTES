import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderDetail } from "../types";
import { FiscalEmissionDialog } from "./FiscalEmissionDialog";
import type { FiscalDocument, FiscalIssuer, FiscalPreview } from "./api";

const mocks = vi.hoisted(() => ({ api: vi.fn(), pdf: vi.fn(), artifact: vi.fn() }));
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: mocks.api, downloadFiscalPdf: mocks.pdf, downloadFiscalArtifact: mocks.artifact }));
const issuer: FiscalIssuer = { environment: "mock", ruc: "20999999991", legal_name: "Emisor sintético", address: "Dirección de práctica", ubigeo: "150101", currency: "PEN", tax_regime: "GENERAL", verified_at: "2026-11-07", verification_note: "Perfil sintético", default_affectation: "10", default_tax_rate: "18.00", reduced_rate_verified: false, version: 1, series: [] };
const order = { id: 901, version: 3, payment_status: "paid", remaining_amount: 0, delivery_fee_status: "final" } as OrderDetail;
const preview: FiscalPreview = { preview_hash: "server-hash", environment: "mock", emission_allowed: true, allowed_document_types: ["01", "03"], issues: [], snapshot: { order_id: 901, order_folio: 901, order_version: 3, document_type: "03", customer: { document_type: "DNI", document_number: "00123456" }, issuer, items: [{ order_item_id: 1, description: "Pizza de prueba", quantity: "1.0000", unit_price: "30.00", gross_amount: "30.00", discount: "0.00", net_amount: "25.42", tax_amount: "4.58", total: "30.00", affectation: "10", tax_rate: "18.00" }], subtotal: "30.00", discount: "0.00", delivery_fee: "0.00", taxable_base: "25.42", tax_amount: "4.58", total: "30.00", currency: "PEN", issued_at: "2026-11-07" } };
const accepted: FiscalDocument = { id: "local-document", order_id: 901, document_type: "03", series: "B001", number: "00000001", file_name: "synthetic", environment: "mock", local_status: "accepted", provider_status: "ACEPTADO", version: 1, total: "30.00", currency: "PEN", created_at: "2026-11-07", faults: [], notes: [], snapshot: preview.snapshot, artifacts: [{ id: "pdf", kind: "pdf", format: "ticket80mm", media_type: "application/pdf", download_url: "/api/v1/fiscal/documents/local-document/artifacts/pdf" }] };
beforeEach(() => {
  sessionStorage.clear(); mocks.api.mockReset(); mocks.pdf.mockReset(); mocks.artifact.mockReset();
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
function view(type: "01" | "03" = "03", value = order) { return render(<FiscalEmissionDialog order={value} type={type} scope="user:1:1" onClose={vi.fn()} onDocument={vi.fn()} />); }
async function prepare() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
  expect(screen.getByLabelText("Nombre del cliente (opcional)")).not.toBeRequired();
  fireEvent.change(screen.getByLabelText("Número de DNI"), { target: { value: "00123456" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
  await screen.findByRole("region", { name: "Resumen calculado por el servidor" });
}

describe("Local fiscal emission", () => {
  it("exige una identidad y una confirmación explícita en producción y conserva el intento al hacer doble clic", async () => {
    const normal = mocks.api.getMockImplementation()!;
    const production = { ...issuer, environment: "production" as const, tax_regime: "RMT" as const };
    mocks.api.mockImplementation((path, options) => {
      if (path === "/settings") return Promise.resolve({ configured: true, issuer: production, production_enabled: true });
      if (path === "/previews") return Promise.resolve({ ...preview, environment: "production", snapshot: { ...preview.snapshot, issuer: production } });
      if (path === "/documents") return Promise.resolve({ ...accepted, environment: "production" });
      return normal(path, options);
    });
    view();
    await waitFor(() => expect(screen.getByRole("button", { name: "Revisar comprobante" })).toBeEnabled());
    expect(screen.queryByRole("option", { name: "Sin documento" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    expect(screen.getByRole("alert")).toHaveTextContent("8 dígitos");
    fireEvent.change(screen.getByLabelText("Número de DNI"), { target: { value: "00000001" } });
    fireEvent.change(screen.getByLabelText("Nombre del cliente (opcional)"), { target: { value: "Cliente de prueba" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar comprobante" }));
    const confirm = await screen.findByRole("button", { name: "Confirmar emisión en producción" });
    expect(confirm).toBeDisabled();
    expect(screen.queryByText(/sin validez tributaria/i)).toBeNull();
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText("Aceptado")).toBeVisible();
    expect(mocks.api.mock.calls.filter(([path]) => path === "/documents")).toHaveLength(1);
  });
  it("looks up the RUC in the order scope and includes its name in a manually reviewed invoice", async () => {
    const normal = mocks.api.getMockImplementation()!;
    mocks.api.mockImplementation((path, options) => path === "/identity-lookup" ? Promise.resolve({
      status: "found", name: "Cliente de muestra S.A.C.", source: "sunat_padron", source_date: "2026-11-28",
    }) : normal(path, options));
    view("01");
    const doc = await screen.findByLabelText("Número de RUC");
    await waitFor(() => expect(doc).toBeEnabled());
    fireEvent.change(doc, { target: { value: "20100070970" } });
    const name = screen.getByLabelText("Razón social (para la factura)");
    await waitFor(() => expect(name).toHaveValue("Cliente de muestra S.A.C."));
    expect(screen.getByText("Padrón SUNAT del 28/11/2026")).toBeVisible();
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
    await screen.findByText("Aceptado");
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
    view();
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
      await screen.findByText("Aceptado");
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
    await screen.findByText("Aceptado");
    const call = mocks.api.mock.calls.find(([path]) => path === "/documents")!;
    expect(JSON.parse(call[1].body)).toEqual({ order_id: 901, expected_version: 3, document_type: "03", customer: { document_type: "DNI", document_number: "00123456" }, preview_hash: "server-hash" });
    expect(call[1].idempotencyKey).toMatch(/^fiscal-/);
    fireEvent.click(screen.getByRole("button", { name: "Descargar PDF ticket80mm" }));
    await waitFor(() => expect(mocks.pdf).toHaveBeenCalledWith(accepted, "pdf"));
    expect(screen.getByText(/No representa una aceptación de SUNAT/)).toBeVisible();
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
    await screen.findByText("Aceptado");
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
    fireEvent.click(recover); await screen.findByText("Aceptado");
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
    view();
    await screen.findByText(/algunos archivos aún están pendientes/);
    fireEvent.click(screen.getByRole("button", { name: "Comprobar estado" }));
    await screen.findByRole("option", { name: "Hoja A4" });
    fireEvent.change(screen.getByLabelText("Formato de impresión"), { target: { value: "A4" } });
    expect(screen.getByRole("button", { name: "Descargar PDF A4" })).toBeVisible();
    expect(screen.queryByText(/algunos archivos aún están pendientes/)).not.toBeInTheDocument();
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
    view(); const check = await screen.findByRole("button", { name: "Comprobar estado" });
    fireEvent.click(check); await screen.findByRole("alert"); fireEvent.click(check); await screen.findByText("Aceptado");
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
    view(); await screen.findByRole("region", { name: "Estado del comprobante" });
    expect(screen.queryByRole("button", { name: /Descargar PDF/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirmar emisión en práctica" })).not.toBeInTheDocument();
  });
});
