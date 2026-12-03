import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FiscalIssuerEditor } from "./FiscalIssuerEditor";
import type { FiscalIssuer } from "./api";

const api = vi.hoisted(() => vi.fn());
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: api }));
const identityResult = (name: string) => ({ status: "found", source: "sunat_padron", source_date: null, name });
beforeEach(() => {
  api.mockReset().mockImplementation(async (path: string) =>
    path === "/identity-lookup" ? identityResult("Empresa de muestra") : {});
});
afterEach(cleanup);

it.each([
  {regime: "NRUS", note: "Ficha RUC revisada"},
  {regime: "RMT", note: ""},
  {regime: "RMT", note: "F"},
])("registra una ficha $regime con razón social consultada y fuente opcional '$note'", async ({regime, note}) => {
  const saved = vi.fn();
  render(<FiscalIssuerEditor issuer={null} onSaved={saved} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText("RUC del emisor"), {target: {value: "20999999991"}});
  await waitFor(() => expect(screen.getByLabelText("Razón social del emisor")).toHaveValue("Empresa de muestra"));
  fireEvent.change(screen.getByLabelText("Dirección fiscal (opcional)"), {target: {value: "Calle de muestra 100"}});
  fireEvent.click(screen.getByText("Escribir el código a mano"));
  fireEvent.change(screen.getByLabelText("Código de ubigeo"), {target: {value: "150101"}});
  fireEvent.change(screen.getByLabelText("Régimen tributario"), {target: {value: regime}});
  const source = screen.getByLabelText(/Fuente de verificación/i);
  expect(source).not.toBeRequired();
  fireEvent.change(source, {target: {value: note}});
  const save = screen.getByRole("button", {name: "Guardar ficha fiscal"});
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", {name: /Confirmo/}));
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(api.mock.calls.map(([path]) => path)).toEqual(["/identity-lookup", "/settings"]);
  expect(JSON.parse(api.mock.calls[0][1].body)).toEqual({usage: "issuer", document_type: "RUC", document_number: "20999999991"});
  const body = JSON.parse(api.mock.calls[1][1].body);
  expect(body).toMatchObject({ruc: "20999999991", expected_version: 0, tax_regime: regime, verification_confirmed: true,
    environment: "production", series: [], legal_name: "Empresa de muestra", ubigeo: "150101"});
  expect(body.verification_note ?? "").toBe(note);
  expect(body.tax_profiles).toEqual(regime === "NRUS" ? {} : {delivery: {affectation: "10", tax_rate: "18.00"}});
});

it("permite borrar la razón social sugerida y escribirla a mano", async () => {
  render(<FiscalIssuerEditor issuer={null} onSaved={vi.fn()} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText("RUC del emisor"), {target: {value: "20999999991"}});
  const name = screen.getByLabelText("Razón social del emisor");
  await waitFor(() => expect(name).toHaveValue("Empresa de muestra"));
  fireEvent.change(name, {target: {value: ""}});
  expect(name).toHaveValue("");
  fireEvent.change(name, {target: {value: "Nombre corregido"}});
  expect(name).toHaveValue("Nombre corregido");
});

it("conserva el nombre escrito aunque llegue la consulta del RUC anterior o del actual", async () => {
  const replies: ((name: string) => void)[] = [];
  api.mockImplementation(() => new Promise(resolve => replies.push(name => resolve(identityResult(name)))));
  render(<FiscalIssuerEditor issuer={null} onSaved={vi.fn()} onCancel={() => {}} />);
  const ruc = screen.getByLabelText("RUC del emisor");
  const name = screen.getByLabelText("Razón social del emisor");
  fireEvent.change(ruc, {target: {value: "20999999991"}});
  await waitFor(() => expect(replies).toHaveLength(1));
  fireEvent.change(ruc, {target: {value: "20100070970"}});
  await waitFor(() => expect(replies).toHaveLength(2));
  await act(async () => replies[0]("Anterior"));
  expect(name).toHaveValue("");
  fireEvent.change(name, {target: {value: "Nombre escrito"}});
  await act(async () => replies[1]("Segundo resultado"));
  expect(name).toHaveValue("Nombre escrito");
});

it("conserva el perfil tributario del producto y la versión al editar una ficha existente", async () => {
  const issuer = {
    version: 4, ruc: "20999999991", legal_name: "Empresa de muestra", address: "Calle uno", ubigeo: "150101",
    tax_regime: "RMT", verification_note: "Ficha revisada", default_affectation: "10", default_tax_rate: "18.00",
    reduced_rate_verified: false, tax_profiles: {"51": {affectation: "10", tax_rate: "18.00"}}, series: [],
  } as unknown as FiscalIssuer;
  const saved = vi.fn();
  render(<FiscalIssuerEditor issuer={issuer} onSaved={saved} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText("Dirección fiscal (opcional)"), {target: {value: "Calle dos"}});
  fireEvent.click(screen.getByRole("checkbox", {name: /Confirmo/}));
  fireEvent.click(screen.getByRole("button", {name: "Guardar ficha fiscal"}));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({
    expected_version: 4, address: "Calle dos", verification_note: "Ficha revisada", tax_profiles: issuer.tax_profiles, series: [],
  });
});
