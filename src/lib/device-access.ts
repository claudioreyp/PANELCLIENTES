import { API_BASE } from "./runtime";

export type DeviceSession = { linked: boolean; branch_id?: number; business_id?: number; branch_name?: string; csrf_token?: string; user: { id: string; name: string; roles: string[] } | null };
let csrf = "";
export class DeviceAccessError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export function deviceCsrf() { return csrf; }

const deviceLinkedKey = "impulsa.deviceLinked";
export function rememberDeviceLink(linked: boolean) {
  if (linked) localStorage.setItem(deviceLinkedKey, "true");
  else localStorage.removeItem(deviceLinkedKey);
}

export function hasRememberedDeviceLink() { return localStorage.getItem(deviceLinkedKey) === "true"; }

export async function deviceRequest<T>(path: string, body?: unknown, key?: string): Promise<T> {
  const response = await fetch(`${API_BASE}/auth/devices/${path}`, {
    credentials: "include", cache: "no-store", method: body === undefined ? "GET" : "POST",
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(csrf ? { "X-CSRF-Token": csrf } : {}), ...(key ? { "Idempotency-Key": key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new DeviceAccessError(typeof result?.detail === "string" ? result.detail : "No se pudo completar el acceso. Reintenta o actualiza la API.", response.status);
  return result as T;
}

export async function getDeviceSession() {
  const result = await deviceRequest<DeviceSession>("session");
  if (typeof result?.linked !== "boolean" || (result.user !== null &&
      (!result.linked || typeof result.user?.id !== "string" || typeof result.user.name !== "string"
        || !Number.isSafeInteger(result.business_id) || !Number.isSafeInteger(result.branch_id)))) {
    throw new DeviceAccessError("No se pudo verificar el acceso de este dispositivo. Vuelve a intentarlo.", 502);
  }
  csrf = result.csrf_token || "";
  rememberDeviceLink(result.linked);
  return result;
}
