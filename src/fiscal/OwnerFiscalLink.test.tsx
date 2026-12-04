import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FiscalSettings from "./FiscalSettings";

const request = vi.hoisted(() => vi.fn());
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: request }));
const scope = { businessId: 1, branchId: 2, branchName: "Sucursal de prueba" };
const link = { business_id: 1, branch_id: 2, environment: "production", configured: true, profile_ready: true,
  ruc: "20999999991", legal_name: "Emisor de prueba", boleta_series: "B901", factura_series: "F901" };
function openLink(owner = true) {
  return render(<MemoryRouter initialEntries={["/configuracion/sunat?vincular=apisunat"]}>
    <FiscalSettings fiscalAccess={false} ownerScope={owner ? scope : undefined} />
  </MemoryRouter>);
}
beforeEach(() => {
  request.mockReset().mockResolvedValue(link);
  sessionStorage.setItem("impulsa.businessId", "1"); sessionStorage.setItem("impulsa.branchId", "2");
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

it("abre el vínculo del dueño al recargar y verifica únicamente las series de esa sucursal", async () => {
  openLink();
  expect(await screen.findByDisplayValue("F901")).toBeInTheDocument();
  expect(screen.getByDisplayValue("B901")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Verificar y guardar" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("personaId"), { target: { value: "test_persona" } });
  fireEvent.change(screen.getByLabelText("personaToken"), { target: { value: "test_credential_only" } });
  fireEvent.change(screen.getByLabelText("RUC de la ficha de APISUNAT"), { target: { value: link.ruc } });
  fireEvent.click(screen.getByLabelText(/He cotejado/));
  fireEvent.click(screen.getByRole("button", { name: "Verificar y guardar" }));
  expect(await screen.findByText("Conexión verificada y guardada en producción.")).toBeInTheDocument();
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/link?environment=production", "/link"]);
  const options = request.mock.calls[1][1];
  expect(options.method).toBe("PUT");
  expect(JSON.parse(options.body)).toEqual({ environment: "production", confirmed_ruc: link.ruc, persona_id: "test_persona",
    persona_token: "test_credential_only", boleta_series: "B901", factura_series: "F901", identity_confirmed: true });
  expect(screen.getByLabelText("personaToken")).toHaveValue("");
});

it("rechaza datos de otra sucursal antes de mostrar los campos de credenciales", async () => {
  request.mockResolvedValue({ ...link, branch_id: 3 });
  openLink();
  expect(await screen.findByRole("alert")).toHaveTextContent("sucursal actual");
  expect(screen.queryByLabelText("personaToken")).toBeNull();
});

it("configura una sede nueva con la conexión del negocio y su código de establecimiento", async () => {
  const source = {issuer_id: 15, branch_name: "Principal", legal_name: "Empresa", ruc: "20999999991", tax_regime: "RMT", version: 3};
  const fresh = {...link, profile_ready: false, configured: false, ruc: null, boleta_series: null, factura_series: null,
    business_connections: [source], version: 0};
  request.mockResolvedValueOnce(fresh).mockResolvedValueOnce({...fresh, ruc: source.ruc, configured: true, profile_ready: true,
    boleta_series: "B022", factura_series: "F022", shared_issuer_id: 15, establishment_code: "0014", version: 1});
  openLink();
  const establishment = await screen.findByLabelText("Código de establecimiento SUNAT");
  expect(screen.queryByLabelText("personaToken")).toBeNull();
  fireEvent.change(establishment, {target: {value: "0014"}});
  fireEvent.change(screen.getByLabelText("Serie de boleta"), {target: {value: "B022"}});
  fireEvent.change(screen.getByLabelText("Serie de factura (opcional)"), {target: {value: "F022"}});
  fireEvent.click(screen.getByLabelText(/Confirmo el establecimiento/));
  fireEvent.click(screen.getByRole("button", {name: "Verificar y guardar"}));
  expect(await screen.findByText("Conexión verificada y guardada en producción.")).toBeInTheDocument();
  expect(request.mock.calls[1][0]).toBe("/link/shared");
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({source_issuer_id: 15, source_version: 3, expected_version: 0,
    confirmed_ruc: source.ruc, establishment_code: "0014", boleta_series: "B022", factura_series: "F022", identity_confirmed: true});
});

it("ignora la URL de vinculación sin permiso de dueño", () => {
  openLink(false);
  expect(screen.queryByLabelText("personaToken")).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("cambia al ambiente Desarrollo con credenciales independientes y solo consulta la muestra permitida", async () => {
  const dev = { ...link, tax_regime: "NRUS", factura_series: null, environment: "development" };
  request.mockImplementation(async path => {
    if (path === "/link?environment=production") return link;
    if (path === "/link?environment=development") return dev;
    if (path === "/development-sample?document_type=03") return {
      environment: "development", document_type: "03", label: "Muestra de Desarrollo · sin validez tributaria",
      series: "B001", issuer: { legal_name: dev.legal_name, ruc: dev.ruc }, customer: { name: "Cliente de muestra" },
      items: [{ description: "Menú", quantity: "1", total: "10.00" }], taxable_base: "0.00", tax_amount: "0.00", total: "10.00",
    };
    throw new Error("Petición inesperada");
  });
  openLink();
  fireEvent.change(await screen.findByLabelText("personaToken"), { target: { value: "test_only" } });
  fireEvent.change(screen.getByLabelText("Ambiente"), { target: { value: "development" } });
  expect(await screen.findByLabelText("personaToken")).toHaveValue("");
  expect(screen.queryByLabelText(/Serie de factura/)).toBeNull();
  expect(screen.queryByRole("button", { name: /factura de muestra/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ver boleta de muestra" }));
  expect(await screen.findByText(/Muestra de Desarrollo · sin validez/)).toBeVisible();
  expect(request.mock.calls.map(([path, options]) => [path, options.method || "GET"])).toEqual([
    ["/link?environment=production", "GET"], ["/link?environment=development", "GET"], ["/development-sample?document_type=03", "GET"],
  ]);
});

it("vincula la primera serie B sin requerir una serie F en RMT", async () => {
  request.mockResolvedValueOnce({ ...link, tax_regime: "RMT", configured: false, boleta_series: null, factura_series: null })
    .mockResolvedValueOnce({ ...link, boleta_series: "B017", factura_series: null });
  openLink();
  fireEvent.change(await screen.findByLabelText("Serie de boleta"), { target: { value: "b017" } });
  fireEvent.change(screen.getByLabelText("personaId"), { target: { value: "sample_id" } });
  fireEvent.change(screen.getByLabelText("personaToken"), { target: { value: "sample_token" } });
  fireEvent.change(screen.getByLabelText("RUC de la ficha de APISUNAT"), { target: { value: link.ruc } });
  fireEvent.click(screen.getByLabelText(/He cotejado/));
  fireEvent.click(screen.getByRole("button", { name: "Verificar y guardar" }));
  expect(await screen.findByText("Conexión verificada y guardada en producción.")).toBeVisible();
  const body = JSON.parse(request.mock.calls[1][1].body);
  expect(body.boleta_series).toBe("B017");
  expect(body.factura_series).toBeUndefined();
});
