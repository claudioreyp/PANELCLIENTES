import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  signIn: vi.fn(),
  signInDev: vi.fn(),
}));

vi.mock("../lib/auth", () => ({
  useAuth: () => ({ ...authMock, canUseDevMode: false }),
}));

import { LoginPage } from "./Login";

function renderLogin(state?: { email?: string; businessId?: number; returnTo?: string }) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: "/login", state }]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<h1>POS abierto</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("restaurant login", () => {
  afterEach(cleanup);

  beforeEach(() => {
    authMock.signIn.mockReset();
    authMock.signIn.mockResolvedValue(undefined);
  });

  it("submits with Enter and redirects after a successful login", async () => {
    renderLogin();
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "owner@pizza.test" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "secret" } });
    fireEvent.submit(screen.getByRole("button", { name: "Entrar" }).closest("form")!);

    await waitFor(() => expect(authMock.signIn).toHaveBeenCalledWith("owner@pizza.test", "secret"));
    expect(await screen.findByRole("heading", { name: "POS abierto" })).toBeInTheDocument();
  });

  it("opens the role's home even if the previous worker requested a specific order", async () => {
    renderLogin({ returnTo: "/pedidos?mesa=4#pedido-17" });
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: "owner@pizza.test" } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));

    await waitFor(() => expect(authMock.signIn).toHaveBeenCalledWith("owner@pizza.test", "secret"));
    expect(await screen.findByRole("heading", { name: "POS abierto" })).toBeVisible();
  });

  it.each([
    ["EQUIPO@pizza.test", 42],
    ["otro@pizza.test", undefined],
  ] as const)("applies the verified invitation only to the matching email %s", async (email, expectedBusiness) => {
    renderLogin({ email: "equipo@pizza.test", businessId: 42 });
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue("equipo@pizza.test");
    fireEvent.change(screen.getByLabelText("Correo electrónico"), { target: { value: email } });
    fireEvent.change(screen.getByLabelText("Contraseña"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByRole("heading", { name: "POS abierto" });
    expect(authMock.signIn.mock.calls).toEqual([expectedBusiness ? [email, "secret", expectedBusiness] : [email, "secret"]]);
  });
});
