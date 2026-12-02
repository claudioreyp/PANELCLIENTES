import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FiscalTaxTreatment } from "./FiscalTaxTreatment";
import type { FiscalIssuer } from "./api";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./api", () => ({ fiscalApi: request }));
const issuer: FiscalIssuer = { environment: "production", tax_regime: "RMT", default_affectation: "10",
  default_tax_rate: "18.00", tax_profiles: { delivery: { affectation: "10", tax_rate: "18.00" } },
  verification_note: "Fuente previa", version: 3, reduced_rate_verified: false, currency: "PEN", series: [],
  ubigeo: "150101", ruc: "20999999991", legal_name: "Emisor de prueba", address: "Dirección de prueba" };
afterEach(() => { cleanup(); request.mockReset(); });

it("conserva el perfil del envío al cambiar solo productos y exige confirmar el nuevo tratamiento", async () => {
  const onSaved = vi.fn();
  request.mockResolvedValue({});
  render(<FiscalTaxTreatment issuer={issuer} owner onSaved={onSaved} />);
  fireEvent.click(screen.getByRole("button", { name: "Editar tratamiento tributario" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Aplicar el tratamiento/ }));
  fireEvent.change(screen.getByLabelText("Tratamiento habitual de los productos"), { target: { value: "20" } });
  expect(screen.getByRole("button", { name: "Guardar impuestos" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Confirmo el tratamiento/ }));
  fireEvent.click(screen.getByRole("button", { name: "Guardar impuestos" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ expected_version: 3, products: { affectation: "20", tax_rate: "0.00" },
    delivery: issuer.tax_profiles!.delivery, verification_note: issuer.verification_note, verification_confirmed: true, reduced_rate_verified: false });
});
