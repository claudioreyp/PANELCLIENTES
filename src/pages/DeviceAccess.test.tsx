import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevicePinPage } from "./DeviceAccess";
import { DeviceAccessError } from "../lib/device-access";

const mock = vi.hoisted(() => ({ request: vi.fn(), signIn: vi.fn() }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ signInDevice: mock.signIn }) }));
vi.mock("../lib/device-access", async original => ({
  ...await original<typeof import("../lib/device-access")>(), deviceRequest: mock.request,
  getDeviceSession: async () => ({ linked: true, branch_name: "Sucursal de prueba", user: null }),
}));
beforeEach(() => { localStorage.clear(); mock.request.mockReset().mockResolvedValue({}); mock.signIn.mockReset().mockResolvedValue(undefined); });
afterEach(cleanup);

async function openPad() {
  render(<MemoryRouter><DevicePinPage /></MemoryRouter>);
  return screen.findByRole("group", { name: /Teclado PIN/ });
}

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
