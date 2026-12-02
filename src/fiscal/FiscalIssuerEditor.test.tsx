import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FiscalIssuerEditor } from "./FiscalIssuerEditor";
import type { FiscalIssuer } from "./api";

const api = vi.hoisted(() => vi.fn());
vi.mock("./api", async original => ({ ...await original<typeof import("./api")>(), fiscalApi: api }));
vi.mock("./identityLookup", () => ({ useIdentityLookup: (_usage: string, _type: string, ruc: string) => ({
  name: ruc.length === 11 ? "Empresa de muestra" : null, loading: false, message: "",
}) }));
beforeEach(() => { api.mockReset().mockResolvedValue({}); });
afterEach(cleanup);

it.each(["NRUS", "RMT"])("registra una ficha %s con la razón social consultada y mantiene las series en Vinculación", async regime => {
  const saved = vi.fn();
  render(<FiscalIssuerEditor issuer={null} onSaved={saved} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText("RUC del emisor"), {target: {value: "20999999991"}});
  expect(screen.getByLabelText("Razón social del emisor")).toHaveValue("Empresa de muestra");
  fireEvent.change(screen.getByLabelText("Dirección fiscal"), {target: {value: "Calle de muestra 100"}});
  fireEvent.click(screen.getByText("Escribir el código a mano"));
  fireEvent.change(screen.getByLabelText("Código de ubigeo"), {target: {value: "150101"}});
  fireEvent.change(screen.getByLabelText("Régimen tributario"), {target: {value: regime}});
  fireEvent.change(screen.getByLabelText("Fuente de verificación"), {target: {value: "Ficha RUC revisada"}});
  fireEvent.click(screen.getByRole("checkbox", {name: /Confirmo/}));
  fireEvent.click(screen.getByRole("button", {name: "Guardar ficha fiscal"}));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(api.mock.calls).toHaveLength(1);
  expect(api.mock.calls[0][0]).toBe("/settings");
  const body = JSON.parse(api.mock.calls[0][1].body);
  expect(body).toMatchObject({ruc: "20999999991", expected_version: 0, tax_regime: regime, verification_confirmed: true,
    environment: "production", series: [], legal_name: "Empresa de muestra", ubigeo: "150101"});
  expect(body.tax_profiles).toEqual(regime === "NRUS" ? {} : {delivery: {affectation: "10", tax_rate: "18.00"}});
});

it("conserva el perfil tributario del producto y la versión al editar una ficha existente", async () => {
  const issuer = {
    version: 4, ruc: "20999999991", legal_name: "Empresa de muestra", address: "Calle uno", ubigeo: "150101",
    tax_regime: "RMT", verification_note: "Ficha revisada", default_affectation: "10", default_tax_rate: "18.00",
    reduced_rate_verified: false, tax_profiles: {"51": {affectation: "10", tax_rate: "18.00"}}, series: [],
  } as unknown as FiscalIssuer;
  const saved = vi.fn();
  render(<FiscalIssuerEditor issuer={issuer} onSaved={saved} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText("Dirección fiscal"), {target: {value: "Calle dos"}});
  fireEvent.click(screen.getByRole("checkbox", {name: /Confirmo/}));
  fireEvent.click(screen.getByRole("button", {name: "Guardar ficha fiscal"}));
  await waitFor(() => expect(saved).toHaveBeenCalledOnce());
  expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({expected_version: 4, address: "Calle dos", tax_profiles: issuer.tax_profiles, series: []});
});
