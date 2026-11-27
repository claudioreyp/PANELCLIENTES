import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPasswordRecovery, recoveryPasswordIssue } from "./password-recovery";

const mocks = vi.hoisted(() => ({
  createRecoverySupabase: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  verifyOtp: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("./supabase", () => ({ createRecoverySupabase: mocks.createRecoverySupabase }));

const email = "owner@example.com";
const token = "012345";
const password = " A-valid-Password6! ";
const remoteError = { message: "raw service error" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createRecoverySupabase.mockReturnValue({ auth: mocks });
  mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  mocks.verifyOtp.mockResolvedValue({ data: { session: { access_token: "test-token" } }, error: null });
  mocks.updateUser.mockResolvedValue({ data: { user: { id: "test-user" } }, error: null });
  mocks.signOut.mockResolvedValue({ error: null });
});

async function verifiedRecovery() {
  const recovery = createPasswordRecovery();
  await recovery.requestCode(email);
  await recovery.verifyCode(email, token);
  return recovery;
}

describe("recoveryPasswordIssue", () => {
  it("preserves the minimum length, character rules and whitespace", () => {
    expect(recoveryPasswordIssue("Aa1!12345678")).toBeNull();
    expect(recoveryPasswordIssue(password)).toBeNull();
    for (const invalid of ["Aa1!1234567", "aa1!12345678", "AA1!12345678", "Aa!Abcdefghi", "Aa1 12345678"]) {
      expect(recoveryPasswordIssue(invalid)).toContain("al menos 12 caracteres");
    }
  });

  it.each(["a".repeat(68), "á".repeat(34), "🍕".repeat(17)])("accepts exactly 72 UTF-8 bytes and rejects 73", suffix => {
    const atLimit = `Aa1!${suffix}`;
    expect(recoveryPasswordIssue(atLimit)).toBeNull();
    expect(recoveryPasswordIssue(`${atLimit}a`)).toContain("72 bytes");
  });
});

describe("password recovery", () => {
  it("uses the fixed POS redirect and recovery OTP and retains leading zeroes and password whitespace", async () => {
    const recovery = createPasswordRecovery();
    expect(mocks.createRecoverySupabase).not.toHaveBeenCalled();
    await recovery.requestCode(" OWNER@EXAMPLE.COM ");
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith(email, { redirectTo: "https://pos.escalarai.tech/recuperar-contrasena" });
    await recovery.verifyCode(email, ` ${token} `);
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email, token, type: "recovery" });
    await recovery.changePassword(password);
    expect(mocks.updateUser).toHaveBeenCalledWith({ password });
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "session-expired" });
    await recovery.dispose();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it("requires a successful verification for the requested email before changing the password", async () => {
    const recovery = createPasswordRecovery();
    await expect(recovery.verifyCode(email, token)).rejects.toMatchObject({ code: "session-expired" });
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "session-expired" });
    await recovery.requestCode(email);
    await expect(recovery.verifyCode("other@example.com", token)).rejects.toMatchObject({ code: "session-expired" });
    await expect(recovery.verifyCode(email, "01234X")).rejects.toThrow("código numérico");
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.updateUser).not.toHaveBeenCalled();
    await recovery.verifyCode(email, "01234567");
    expect(mocks.verifyOtp).toHaveBeenCalledWith({ email, token: "01234567", type: "recovery" });
  });

  it("preserves privacy of the submitted email and returns sanitized errors", async () => {
    const recovery = createPasswordRecovery();
    mocks.resetPasswordForEmail.mockResolvedValueOnce({ error: { ...remoteError, status: 400, code: "email_address_not_authorized" } });
    await expect(recovery.requestCode(email)).resolves.toBeUndefined();
    mocks.resetPasswordForEmail.mockRejectedValueOnce(new TypeError("Failed to fetch: raw endpoint"));
    await expect(recovery.requestCode(email)).rejects.toThrow("No pudimos solicitar el código");
    mocks.verifyOtp.mockResolvedValueOnce({ error: { ...remoteError, status: 403, code: "otp_expired" } });
    await expect(recovery.verifyCode(email, token)).rejects.toThrow("código es incorrecto o venció");
    await expect(recovery.verifyCode(email, token)).resolves.toBeUndefined();
  });

  it.each([
    { status: 400, code: "email_address_invalid" },
    { status: 429, code: "over_email_send_rate_limit" },
    { status: 429, code: undefined },
  ])("uses the generic response for recipient-specific and unclassified request errors ($status, $code)", async error => {
    const recovery = createPasswordRecovery();
    const unknown = await recovery.requestCode("unknown@example.com");
    mocks.resetPasswordForEmail.mockResolvedValue({ error: { ...remoteError, ...error } });
    await expect(recovery.requestCode(email)).resolves.toBe(unknown);
    await expect(recovery.requestCode(email)).resolves.toBe(unknown);
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(3);
    await expect(recovery.verifyCode(email, token)).resolves.toBeUndefined();
  });

  it("reports a client-wide request throttle and preserves the prior code after a throttled resend", async () => {
    const recovery = createPasswordRecovery();
    await recovery.requestCode(email);
    mocks.resetPasswordForEmail.mockResolvedValueOnce({ error: { ...remoteError, status: 429, code: "over_request_rate_limit" } });
    await expect(recovery.requestCode(email)).rejects.toThrow("demasiados intentos");
    await expect(recovery.verifyCode(email, token)).resolves.toBeUndefined();
  });

  it("supports retrying a rejected password and rejects locally weak passwords without updating", async () => {
    const recovery = await verifiedRecovery();
    await expect(recovery.changePassword("too short")).rejects.toThrow("al menos 12 caracteres");
    expect(mocks.updateUser).not.toHaveBeenCalled();
    mocks.updateUser.mockResolvedValueOnce({ error: { ...remoteError, status: 422, code: "same_password" } });
    await expect(recovery.changePassword(password)).rejects.toThrow("distinta de la anterior");
    expect(mocks.signOut).not.toHaveBeenCalled();
    await expect(recovery.changePassword("AnotherPassword7!")).resolves.toBeUndefined();
  });

  it("discards the temporary session on expiry and does not accept its previous verification", async () => {
    const recovery = await verifiedRecovery();
    mocks.updateUser.mockResolvedValueOnce({ error: { ...remoteError, status: 401, code: "session_expired" } });
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "session-expired" });
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "session-expired" });
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it("does not repeat an update whose first outcome could not be confirmed", async () => {
    const recovery = await verifiedRecovery();
    mocks.updateUser.mockRejectedValueOnce(new TypeError("Failed to fetch: raw endpoint"));
    mocks.signOut.mockRejectedValueOnce(new Error("raw sign out failure"));
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "unconfirmed" });
    await expect(recovery.changePassword(password)).rejects.toMatchObject({ code: "session-expired" });
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it("revokes a session acquired during disposal and rejects concurrent and later calls", async () => {
    const recovery = createPasswordRecovery();
    await recovery.requestCode(email);
    let verify: (result: unknown) => void = () => {};
    mocks.verifyOtp.mockImplementationOnce(() => new Promise(resolve => { verify = resolve; }));
    const verification = recovery.verifyCode(email, token);
    await expect(recovery.verifyCode(email, token)).rejects.toThrow("Espera a que termine");
    const disposal = recovery.dispose();
    verify({ data: { session: { access_token: "test-token" } }, error: null });
    await Promise.all([verification, disposal]);
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    await expect(recovery.requestCode(email)).rejects.toMatchObject({ code: "session-expired" });
    await recovery.dispose();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it("reports a safe configuration error if Supabase is unavailable", async () => {
    const recovery = createPasswordRecovery();
    mocks.createRecoverySupabase.mockReturnValue(null);
    await expect(recovery.requestCode(email)).rejects.toThrow("recuperación por correo no está disponible");
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});
