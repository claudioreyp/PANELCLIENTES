import { isAuthServiceUnavailable } from "./auth-errors";
import { createRecoverySupabase } from "./supabase";

const recoveryRedirect = "https://pos.escalarai.tech/recuperar-contrasena";
const passwordRequirements = "Usa al menos 12 caracteres e incluye una mayúscula, una minúscula, un número y un símbolo.";
const maxPasswordBytes = 72;
const passwordSizeHelp = `El máximo es de ${maxPasswordBytes} bytes. Las letras con tilde y los emojis ocupan más de un byte.`;
export const recoveryPasswordHelp = `${passwordRequirements} ${passwordSizeHelp}`;
const recipientRequestErrors = ["email_address_invalid", "email_address_not_authorized", "email_not_confirmed", "user_banned", "user_not_found"];
type RecoveryErrorCode = "retry" | "session-expired" | "unconfirmed";

export class PasswordRecoveryError extends Error {
  constructor(message: string, readonly code: RecoveryErrorCode = "retry") {
    super(message);
    this.name = "PasswordRecoveryError";
  }
}

export function recoveryPasswordIssue(password: string): string | null {
  if (new TextEncoder().encode(password).byteLength > maxPasswordBytes) {
    return `Acorta la contraseña. ${passwordSizeHelp}`;
  }
  if (password.length < 12 || !/[a-z]/.test(password)
    || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[^a-zA-Z0-9\s]/.test(password)) {
    return passwordRequirements;
  }
  return null;
}

function sessionExpired() {
  return new PasswordRecoveryError("Solicita un nuevo código para continuar.", "session-expired");
}

function tooManyAttempts() {
  return new PasswordRecoveryError("Hubo demasiados intentos. Espera un momento y vuelve a probar.");
}

function errorDetails(error: unknown): { code?: string; status?: number; name?: string } {
  return error && typeof error === "object" ? error : {};
}

export function createPasswordRecovery() {
  let client: ReturnType<typeof createRecoverySupabase> = null;
  let requestedEmail = "";
  let verified = false;
  let pending: Promise<void> | undefined;
  let disposal: Promise<void> | undefined;

  function getClient() {
    client ??= createRecoverySupabase();
    if (!client) throw new PasswordRecoveryError("La recuperación por correo no está disponible en este momento.");
    return client.auth;
  }

  async function clearSession() {
    verified = false;
    const previous = client;
    client = null;
    // This recovery client has no persisted credentials. Revoke only its own session.
    if (previous) await previous.auth.signOut({ scope: "local" }).catch(() => {});
  }

  function run(operation: () => Promise<void>) {
    if (disposal) return Promise.reject(sessionExpired());
    if (pending) return Promise.reject(new PasswordRecoveryError("Espera a que termine la solicitud actual."));
    const action = Promise.resolve().then(operation);
    pending = action;
    return action.finally(() => { pending = undefined; });
  }

  function normalizedAddress(email: string) {
    const address = email.trim().toLowerCase();
    if (!address || address.length > 255 || !/^[^@\s]+@[^@\s]+$/.test(address)) {
      throw new PasswordRecoveryError("Escribe un correo electrónico válido.");
    }
    return address;
  }

  return {
    useReceivedCode(email: string): Promise<void> {
      return run(async () => {
        if (verified) await clearSession();
        requestedEmail = normalizedAddress(email);
      });
    },
    requestCode(email: string): Promise<void> {
      return run(async () => {
        const address = normalizedAddress(email);
        if (verified) await clearSession();
        if (address !== requestedEmail) requestedEmail = "";
        const auth = getClient();
        const error = await auth.resetPasswordForEmail(address, { redirectTo: recoveryRedirect })
          .then(result => result.error, (caught: unknown) => caught);
        const { status, code } = errorDetails(error);
        if (status === 429 && code === "over_request_rate_limit") throw tooManyAttempts();
        // Recipient and unclassified delivery limits can be returned only for existing accounts.
        if (error && status !== 429 && !recipientRequestErrors.includes(code ?? "")) {
          throw new PasswordRecoveryError("No pudimos solicitar el código. Revisa tu conexión e inténtalo de nuevo.");
        }
        // Use the same response for existing and unknown accounts.
        requestedEmail = address;
      });
    },

    verifyCode(email: string, code: string): Promise<void> {
      return run(async () => {
        const address = email.trim().toLowerCase();
        const token = code.trim();
        if (!requestedEmail || address !== requestedEmail || verified) throw sessionExpired();
        if (!/^[0-9]{6,10}$/.test(token)) throw new PasswordRecoveryError("Escribe el código numérico del correo.");
        const auth = getClient();
        const result = await auth.verifyOtp({ email: address, token, type: "recovery" })
          .catch((error: unknown) => ({ data: null, error }));
        if (!result.error && result.data?.session?.access_token) {
          verified = true;
          requestedEmail = "";
          return;
        }
        const { status } = errorDetails(result.error);
        if (status === 429) throw tooManyAttempts();
        if (!result.error || isAuthServiceUnavailable(result.error)) {
          await clearSession();
          throw new PasswordRecoveryError("No pudimos verificar el código. Inténtalo nuevamente o solicita otro.");
        }
        throw new PasswordRecoveryError("El código es incorrecto o venció. Revisa el correo o solicita otro código.");
      });
    },

    changePassword(password: string): Promise<void> {
      return run(async () => {
        if (!verified) throw sessionExpired();
        const issue = recoveryPasswordIssue(password);
        if (issue) throw new PasswordRecoveryError(issue);
        const auth = getClient();
        const result = await auth.updateUser({ password }).catch((error: unknown) => ({ data: null, error }));
        if (!result.error && result.data?.user?.id) {
          await clearSession();
          return;
        }
        const { status, code, name } = errorDetails(result.error);
        if (status === 429) throw tooManyAttempts();
        if (code === "same_password") throw new PasswordRecoveryError("La nueva contraseña debe ser distinta de la anterior.");
        if (code === "weak_password" || name === "AuthWeakPasswordError") {
          throw new PasswordRecoveryError("El servicio rechazó esa contraseña. Elige otra que cumpla los requisitos.");
        }
        if (status === 401 || status === 403 || name === "AuthSessionMissingError"
          || ["session_not_found", "session_expired", "bad_jwt", "reauthentication_needed", "current_password_required"].includes(code ?? "")) {
          await clearSession();
          throw sessionExpired();
        }
        if (typeof status === "number" && status >= 400 && status < 500) {
          throw new PasswordRecoveryError("No pudimos guardar la contraseña. Revisa los requisitos y vuelve a intentarlo.");
        }
        await clearSession();
        throw new PasswordRecoveryError("No pudimos confirmar el cambio. Intenta iniciar sesión con tu nueva contraseña antes de solicitar otro código.", "unconfirmed");
      });
    },

    dispose(): Promise<void> {
      disposal ??= (pending ?? Promise.resolve()).catch(() => {}).then(() => {
        requestedEmail = "";
        return clearSession();
      });
      return disposal;
    },
  };
}
