import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ActivateDevicePage, DevicePinPage } from "./DeviceAccess";
import { DeviceAccessError } from "../lib/device-access";

const mock = vi.hoisted(() => ({ request: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), user: null as { id: string } | null }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ user: mock.user, signInDevice: mock.signIn, signOut: mock.signOut }) }));
vi.mock("../lib/device-access", async original => ({
  ...await original<typeof import("../lib/device-access")>(), deviceRequest: mock.request,
  getDeviceSession: async () => ({ linked: true, branch_name: "Sucursal de prueba", user: null }),
}));
beforeEach(() => {
  localStorage.clear();
  mock.user = null;
  mock.request.mockReset().mockResolvedValue({});
  mock.signIn.mockReset().mockResolvedValue(undefined);
  mock.signOut.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

async function openPad() {
  render(<MemoryRouter><DevicePinPage /></MemoryRouter>);
  return screen.findByRole("group", { name: /Teclado PIN/ });
}

async function openActivation() {
  window.history.replaceState(null, "", "/activar-dispositivo#token=prueba-qr");
  mock.request.mockResolvedValueOnce({ branch_name: "Sucursal de prueba" });
  render(
    <BrowserRouter>
      <Routes>
        <Route path="/activar-dispositivo" element={<ActivateDevicePage />} />
        <Route path="/acceso-pin" element={<DevicePinPage />} />
        <Route path="/" element={<h1>Sesión del miembro</h1>} />
      </Routes>
    </BrowserRouter>,
  );
  expect(await screen.findByText(/vinculado a Sucursal de prueba/)).toBeVisible();
  return screen.getByRole("button", { name: "Activar" });
}

it("opens a scanned link, activates the named device and admits a member with their PIN", async () => {
  const activate = await openActivation();
  expect(mock.request).toHaveBeenCalledWith("preview", { token: "prueba-qr" });
  expect(window.location.hash).toBe("");
  expect(activate).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Nombre del dispositivo"), { target: { value: " Tablet de sala " } });
  fireEvent.click(activate);

  const pad = await screen.findByRole("group", { name: /Teclado PIN/ });
  expect(window.location.pathname).toBe("/acceso-pin");
  expect(mock.request).toHaveBeenCalledWith("activate", { token: "prueba-qr", name: "Tablet de sala" }, expect.any(String));
  expect(mock.signIn).not.toHaveBeenCalled();
  for (const digit of "0862") fireEvent.keyDown(pad, { key: digit });
  expect(await screen.findByRole("heading", { name: "Sesión del miembro" })).toBeVisible();
  expect(mock.signIn).toHaveBeenCalledOnce();
});

it("keeps the current account until activation succeeds and retries a failed logout without activating twice", async () => {
  mock.user = { id: "qa-admin" };
  const activate = await openActivation();
  expect(mock.signOut).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Nombre del dispositivo"), { target: { value: "Caja" } });
  mock.request.mockRejectedValueOnce(new Error("Activación fallida"));
  fireEvent.click(activate);
  expect(await screen.findByRole("alert")).toHaveTextContent("Activación fallida");
  expect(mock.signOut).not.toHaveBeenCalled();

  mock.signOut.mockRejectedValueOnce(new Error("Sin conexión"));
  fireEvent.click(screen.getByRole("button", { name: /reintentar activación/i }));
  const retryLogout = await screen.findByRole("button", { name: /continuar al acceso por pin/i });
  expect(mock.signOut).toHaveBeenCalledExactlyOnceWith("local");
  expect(screen.queryByRole("group", { name: /Teclado PIN/ })).not.toBeInTheDocument();
  fireEvent.click(retryLogout);
  expect(await screen.findByRole("group", { name: /Teclado PIN/ })).toBeVisible();
  expect(mock.signOut.mock.calls).toEqual([["local"], ["local"]]);
  expect(mock.request.mock.calls.map(([path]) => path)).toEqual(["preview", "activate", "activate"]);
});

it("submits only the PIN on the fourth digit and never lists members", async () => {
  const pad = await openPad();
  await waitFor(() => expect(pad).toHaveFocus());
  for (const digit of "086") fireEvent.keyDown(pad, { key: digit });
  expect(mock.request).not.toHaveBeenCalled();
  expect(screen.getByRole("status", { name: "3 de 4 dígitos ingresados" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "2" }));
  await waitFor(() => expect(mock.signIn).toHaveBeenCalledOnce());
  expect(mock.request).toHaveBeenCalledExactlyOnceWith("login", { pin: "0862" }, expect.any(String));
  expect(JSON.stringify(localStorage)).not.toContain("0862");
});

it("retains the same login attempt on connection failure", async () => {
  const pad = await openPad();
  mock.request.mockRejectedValueOnce(new Error("Sin conexión"));
  for (const digit of "8062") fireEvent.keyDown(pad, { key: digit });
  await screen.findByText("Sin conexión");
  expect(mock.signIn).not.toHaveBeenCalled();
  const previous = mock.request.mock.calls[0];
  fireEvent.click(screen.getByRole("button", { name: "Reintentar ingreso" }));
  await waitFor(() => expect(mock.signIn).toHaveBeenCalled());
  expect(mock.request.mock.calls.at(-1)).toEqual(previous);
});

it("clears a rejected PIN so the next worker can enter", async () => {
  const pad = await openPad();
  mock.request.mockRejectedValueOnce(new DeviceAccessError("PIN incorrecto", 403));
  for (const digit of "1000") fireEvent.keyDown(pad, { key: digit });
  await screen.findByText("PIN incorrecto");
  expect(screen.getByRole("status", { name: "0 de 4 dígitos ingresados" })).toBeVisible();
  for (const digit of "1234") fireEvent.keyDown(pad, { key: digit });
  await waitFor(() => expect(mock.signIn).toHaveBeenCalledOnce());
});
