import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";

const auth = vi.hoisted(() => ({
  signIn: vi.fn(),
  signInDev: vi.fn(),
  signOut: vi.fn(),
}));

const recoveryAuth = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
  verifyOtp: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../lib/auth", () => ({
  useAuth: () => ({ ...auth, user: null, loading: false, canUseDevMode: false }),
}));

vi.mock("../lib/supabase", () => ({
  supabase: null,
  createRecoverySupabase: () => ({ auth: recoveryAuth }),
}));

vi.mock("../lib/device-access", async original => ({
  ...await original<typeof import("../lib/device-access")>(),
  getDeviceSession: async () => ({ linked: false, user: null }),
}));

const restaurantEmail = "owner@pizza.test";
const newPassword = "Sober-Counter-27";
const verificationCode = "123456";
const recoveryPath = "/recuperar-contrasena";

function renderApp(path = recoveryPath) {
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

async function enterEmail() {
  await screen.findByRole("heading", { name: /recupera tu contraseña/i });
  enter("Correo electrónico", restaurantEmail);
}

async function requestCode() {
  await enterEmail();
  click("Enviar código");
  await screen.findByRole("heading", { name: /verifica tu correo/i });
}

async function verifyCode(code = verificationCode) {
  enter("Código de verificación", code);
  click("Verificar código");
  await screen.findByRole("heading", { name: /crea una contraseña nueva/i });
}

function enterPassword(password = newPassword, confirmation = password) {
  enter("Nueva contraseña", password);
  enter("Confirmar contraseña", confirmation);
}

describe("POS password recovery", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    recoveryAuth.resetPasswordForEmail.mockResolvedValue({ error: null });
    recoveryAuth.verifyOtp.mockResolvedValue({ data: { session: { access_token: "local-test-only" } }, error: null });
    recoveryAuth.updateUser.mockResolvedValue({ data: { user: { id: "local-test-owner" } }, error: null });
    recoveryAuth.signOut.mockResolvedValue({ error: null });
  });

  afterEach(cleanup);

  it("accepts the recovery code sent by a manager without sending a replacement", async () => {
    renderApp();
    await enterEmail();
    click("Ya tengo un código");
    await screen.findByLabelText("Código de verificación");
    await verifyCode();
    expect(recoveryAuth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("opens from the real login route with the previously typed email and no automatic send", async () => {
    renderApp("/login");
    await screen.findByLabelText("Correo electrónico");
    enter("Correo electrónico", restaurantEmail);
    fireEvent.click(screen.getByRole("link", { name: "¿Olvidaste tu contraseña?" }));

    expect(await screen.findByRole("heading", { name: /recupera tu contraseña/i })).toBeVisible();
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue(restaurantEmail);
    expect(recoveryAuth.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(auth.signIn).not.toHaveBeenCalled();
  });

  it.each([null, { status: 400, code: "user_not_found", message: "internal user lookup failed" }])(
    "gives the same neutral instructions whether or not the account exists (%j)",
    async (error) => {
      recoveryAuth.resetPasswordForEmail.mockResolvedValueOnce({ error });
      renderApp();
      await enterEmail();
      enter("Correo electrónico", "OWNER@PIZZA.TEST");
      click("Enviar código");

      expect(await screen.findByRole("heading", { name: /verifica tu correo/i })).toBeVisible();
      expect(screen.getByText(/si .*registrad[oa]/i)).toBeVisible();
      expect(screen.queryByText(/internal user lookup failed/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();
      expect(recoveryAuth.resetPasswordForEmail).toHaveBeenCalledOnce();
      expect(recoveryAuth.resetPasswordForEmail).toHaveBeenCalledWith(restaurantEmail, {
        redirectTo: `https://pos.escalarai.tech${recoveryPath}`,
      });
    },
  );

  it("shows a retryable connection error without exposing the provider error", async () => {
    recoveryAuth.resetPasswordForEmail.mockRejectedValueOnce(new Error("internal connection trace"));
    renderApp();
    await enterEmail();
    click("Enviar código");

    expect(await screen.findByRole("alert")).toHaveTextContent(/no pudimos solicitar el código/i);
    expect(screen.queryByText(/internal connection trace/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue(restaurantEmail);
    expect(screen.queryByLabelText("Código de verificación")).not.toBeInTheDocument();

    click("Enviar código");
    expect(await screen.findByRole("heading", { name: /verifica tu correo/i })).toBeVisible();
  });

  it("keeps password fields hidden after an invalid code and lets the user request a replacement", async () => {
    recoveryAuth.verifyOtp.mockResolvedValueOnce({
      data: null,
      error: { status: 403, code: "otp_expired", message: "internal OTP expired" },
    });
    renderApp();
    await requestCode();
    expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();

    enter("Código de verificación", verificationCode);
    click("Verificar código");
    expect(await screen.findByRole("alert")).toHaveTextContent(/el código es incorrecto o venció/i);
    expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();
    expect(recoveryAuth.verifyOtp).toHaveBeenCalledWith({ email: restaurantEmail, token: verificationCode, type: "recovery" });
    expect(recoveryAuth.updateUser).not.toHaveBeenCalled();

    click("Reenviar código");
    await waitFor(() => expect(recoveryAuth.resetPasswordForEmail).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Código de verificación")).toHaveValue("");
    expect(await screen.findByRole("status")).toHaveTextContent(/si .*registrad[oa]/i);
    expect(recoveryAuth.resetPasswordForEmail).toHaveBeenLastCalledWith(restaurantEmail, expect.any(Object));

    await verifyCode("654321");
    expect(screen.getByLabelText("Nueva contraseña")).toBeVisible();
  });

  it("validates both password fields, saves only after code verification and returns to login", async () => {
    renderApp();
    await requestCode();
    await verifyCode();
    expect(screen.getByLabelText("Nueva contraseña")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("Confirmar contraseña")).toHaveAttribute("type", "password");

    enterPassword(newPassword, "Other-Counter-27");
    click("Guardar contraseña");
    expect(await screen.findByRole("alert")).toHaveTextContent(/contraseñas no coinciden/i);
    expect(recoveryAuth.updateUser).not.toHaveBeenCalled();

    enterPassword("aaaaaaaaaaaa");
    click("Guardar contraseña");
    expect(await screen.findByRole("alert")).toHaveTextContent(/al menos 12 caracteres/i);
    expect(recoveryAuth.updateUser).not.toHaveBeenCalled();

    enterPassword(`Aa1!${"á".repeat(34)}a`);
    click("Guardar contraseña");
    expect(await screen.findByRole("alert")).toHaveTextContent(/acorta la contraseña.*72 bytes/i);
    expect(recoveryAuth.updateUser).not.toHaveBeenCalled();

    enterPassword();
    click("Guardar contraseña");
    expect(await screen.findByRole("heading", { name: /contraseña actualizada/i })).toBeVisible();
    expect(recoveryAuth.updateUser).toHaveBeenCalledExactlyOnceWith({ password: newPassword });
    expect(recoveryAuth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Volver a iniciar sesión" }));
    expect(await screen.findByRole("heading", { name: /bienvenido de vuelta/i })).toBeVisible();
    expect(screen.getByLabelText("Correo electrónico")).toHaveValue(restaurantEmail);
    expect(screen.getByLabelText("Contraseña")).toHaveValue("");
  });

  it("starts a fresh verification after the recovery session expires during password save", async () => {
    recoveryAuth.updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: { status: 401, code: "session_expired", message: "internal recovery session expired" },
    });
    renderApp();
    await requestCode();
    await verifyCode();
    enterPassword();
    click("Guardar contraseña");

    expect(await screen.findByRole("heading", { name: /recupera tu contraseña/i })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(/solicita un nuevo código/i);
    expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();
    expect(recoveryAuth.signOut).toHaveBeenCalledWith({ scope: "local" });

    await requestCode();
    expect(recoveryAuth.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("Nueva contraseña")).not.toBeInTheDocument();
    await verifyCode("654321");
    expect(screen.getByLabelText("Nueva contraseña")).toHaveValue("");
    expect(screen.getByLabelText("Confirmar contraseña")).toHaveValue("");
  });
});
