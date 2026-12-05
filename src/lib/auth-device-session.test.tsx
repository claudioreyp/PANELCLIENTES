import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./auth";
import { getDeviceSession, hasRememberedDeviceLink, rememberDeviceLink } from "./device-access";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(), onAuthStateChange: vi.fn(), signOut: vi.fn(), signInWithPassword: vi.fn(),
}));
vi.mock("./supabase", () => ({ supabase: { auth } }));

const worker = { id: "device-member:19", name: "Personal", roles: ["waiter"] };
const owner = { id: "owner", email: "owner@example.test" };
const ownerSession = { user: owner, access_token: "owner-test-token" };
let pinUser: typeof worker | null;
let failLogout: boolean;
let requests: string[];

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  vi.resetAllMocks();
  auth.getSession.mockResolvedValue({ data: { session: null } });
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  auth.signOut.mockResolvedValue({ error: null });
  auth.signInWithPassword.mockResolvedValue({ data: { session: ownerSession, user: owner }, error: null });
  pinUser = worker;
  failLogout = false;
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(init.credentials).toBe("include");
    const path = url.split("/auth/devices/")[1];
    requests.push(path);
    if (path === "session") return Response.json({ linked: true, business_id: 6, branch_id: 9, csrf_token: "device-csrf", user: pinUser });
    if (path !== "logout") throw new Error("Unexpected device operation");
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "device-csrf" });
    if (failLogout) return Response.json({ detail: "Sin conexión" }, { status: 503 });
    pinUser = null;
    return Response.json({ signed_out: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });

it("keeps the last confirmed link until the API explicitly reports an unlinked terminal", async () => {
  rememberDeviceLink(true);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({}));
  await expect(getDeviceSession()).rejects.toThrow(/verificar el acceso/);
  expect(hasRememberedDeviceLink()).toBe(true);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ linked: false, user: null }));
  await getDeviceSession();
  expect(hasRememberedDeviceLink()).toBe(false);
});

it("keeps the paired terminal after PIN logout and follows subsequent email session changes", async () => {
  localStorage.setItem("impulsa.authMode", "device");
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.user?.id).toBe(worker.id));
  failLogout = true;
  await act(async () => { await expect(result.current.signOut()).rejects.toThrow(); });
  expect(result.current.user?.id).toBe(worker.id);
  expect(sessionStorage.getItem("impulsa.branchId")).toBe("9");

  failLogout = false;
  await act(() => result.current.signOut());
  expect(result.current.user).toBeNull();
  expect(localStorage.getItem("impulsa.authMode")).toBe("device");
  expect(sessionStorage.getItem("impulsa.branchId")).toBeNull();
  expect(sessionStorage.getItem("impulsa.businessId")).toBeNull();
  expect(requests.filter(path => path === "logout")).toHaveLength(2);
  expect(auth.signOut).not.toHaveBeenCalled();

  await act(() => result.current.signIn(owner.email, "password"));
  expect(result.current.user).toEqual(owner);
  expect(localStorage.getItem("impulsa.authMode")).toBe("supabase");
  act(() => auth.onAuthStateChange.mock.calls[0][0]("SIGNED_OUT", null));
  expect(result.current.user).toBeNull();
  expect(localStorage.getItem("impulsa.authMode")).toBe("device");
});

it.each([
  { linked: true, scope: "local", mode: "device" },
  { linked: false, scope: "local", mode: null },
])("ends an email session at the appropriate scope when linked=$linked", async ({ linked, scope, mode }) => {
  rememberDeviceLink(linked);
  localStorage.setItem("impulsa.authMode", "supabase");
  sessionStorage.setItem("impulsa.businessId", "11");
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.user?.id).toBe(owner.id));
  auth.signOut.mockResolvedValueOnce({ error: new Error("Servicio no disponible") });
  await act(async () => { await expect(result.current.signOut()).rejects.toThrow(); });
  expect(result.current.user?.id).toBe(owner.id);
  expect(sessionStorage.getItem("impulsa.businessId")).toBe("11");
  await act(() => result.current.signOut());
  expect(auth.signOut).toHaveBeenLastCalledWith({ scope });
  expect(localStorage.getItem("impulsa.authMode")).toBe(mode);
  expect(sessionStorage.getItem("impulsa.businessId")).toBeNull();
  expect(result.current.user).toBeNull();
  expect(requests).toEqual([]);
});

it("removes an older local email session before entering by PIN", async () => {
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.loading).toBe(false));
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  await act(() => result.current.signInDevice());
  expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(result.current.user?.id).toBe(worker.id);
  expect(localStorage.getItem("impulsa.authMode")).toBe("device");
});

it("reflects local logout when the SDK cleared storage despite an upstream error", async () => {
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.user?.id).toBe(owner.id));
  auth.signOut.mockResolvedValue({ error: { status: 503 } });
  auth.getSession.mockResolvedValue({ data: { session: null } });
  await act(() => result.current.signOut());
  expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(result.current.user).toBeNull();
});

it("retains explicitly requested global security logout", async () => {
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.user?.id).toBe(owner.id));
  await act(() => result.current.signOut("global"));
  expect(auth.signOut).toHaveBeenCalledWith({ scope: "global" });
});

it.each([429, 503])("restores a session after a temporary provider failure (%i)", async status => {
  localStorage.setItem("impulsa.authMode", "supabase");
  sessionStorage.setItem("impulsa.branchId", "7");
  auth.getSession.mockResolvedValueOnce({ data: { session: null }, error: { status } });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.restoreError).toBeTruthy());
  act(() => auth.onAuthStateChange.mock.calls[0][0]("INITIAL_SESSION", null));
  expect(result.current.restoreError).toBeTruthy();
  expect(auth.signOut).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("impulsa.branchId")).toBe("7");
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  act(() => result.current.retryRestore());
  await waitFor(() => expect(result.current.user?.id).toBe(owner.id));
  expect(result.current.restoreError).toBeNull();
});

it("refreshes the identity when another tab switches from PIN to email", async () => {
  localStorage.setItem("impulsa.authMode", "device");
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.user?.id).toBe(worker.id));
  auth.getSession.mockResolvedValue({ data: { session: ownerSession } });
  localStorage.setItem("impulsa.authMode", "supabase");
  act(() => window.dispatchEvent(new StorageEvent("storage", { key: "impulsa.authMode", newValue: "supabase" })));
  await waitFor(() => expect(result.current.user?.id).toBe(owner.id));
});
