import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { InvitationPage } from "./Invitation";

const request = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ publicApi: request }));
const session = vi.hoisted(() => ({ user: null as { id: string } | null, signOut: vi.fn() }));
vi.mock("../lib/auth", () => ({ useAuth: () => session }));

function LoginDestination() {
  const { state, search } = useLocation();
  return <p>{state.email} · {state.businessId} · {new URLSearchParams(search).get("metodo")}</p>;
}

afterEach(() => {
  cleanup(); request.mockReset(); session.user = null; session.signOut.mockReset(); window.history.replaceState(null, "", "/");
});

it("waits for the worker to confirm a link and leaves an existing session untouched", async () => {
  session.user = { id: "previous-worker" };
  window.history.replaceState(null, "", "/invitacion#staff_token=example-invite");
  render(<MemoryRouter initialEntries={["/invitacion"]}><Routes>
    <Route path="/invitacion" element={<InvitationPage />} /><Route path="/login" element={<LoginDestination />} />
  </Routes></MemoryRouter>);
  expect(window.location.hash).toBe("");
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue({ status: "confirmed", existing_account: true, email: "personal@example.test", business_id: 18 });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar correo" }));
  expect(await screen.findByText(/contraseña habitual/)).toBeVisible();
  expect(session.signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión e ingresar con mi correo" }));
  expect(session.signOut).toHaveBeenCalledExactlyOnceWith("local");
  expect(await screen.findByText("personal@example.test · 18 · correo")).toBeVisible();
  expect(request).toHaveBeenCalledWith("/staff-invitations/confirm", expect.objectContaining({
    body: JSON.stringify({ token: "example-invite" }), credentials: "omit",
  }));
});

it("returns to login when opened without an invitation", async () => {
  render(<MemoryRouter initialEntries={["/invitacion"]}><Routes>
    <Route path="/invitacion" element={<InvitationPage />} />
    <Route path="/login" element={<h1>Iniciar sesión</h1>} />
  </Routes></MemoryRouter>);
  expect(await screen.findByRole("heading", { name: "Iniciar sesión" })).toBeVisible();
  expect(request).not.toHaveBeenCalled();
});

it("accepts a code on another device and preserves the email after an incorrect code", async () => {
  render(<MemoryRouter initialEntries={["/invitacion?personal=1"]}><InvitationPage /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "Ana@equipo.test" } });
  const code = screen.getByLabelText("Código de confirmación");
  fireEvent.change(code, { target: { value: "123456" } });
  request.mockRejectedValueOnce(new Error("Código incorrecto")).mockResolvedValue({ status: "confirmed" });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar correo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Código incorrecto");
  fireEvent.change(code, { target: { value: "023456" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirmar correo" }));
  expect(await screen.findByRole("heading", { name: "Correo confirmado" })).toBeVisible();
  expect(request.mock.lastCall?.[1].body).toBe(JSON.stringify({ email: "ana@equipo.test", code: "023456" }));
});
