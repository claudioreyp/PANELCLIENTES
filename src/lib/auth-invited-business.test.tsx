import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "./auth";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  signInWithPassword: vi.fn(),
  onAuthStateChange: vi.fn(),
}));
vi.mock("./supabase", () => ({ supabase: { auth } }));

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  auth.getSession.mockReset().mockResolvedValue({ data: { session: null } });
  auth.signInWithPassword.mockReset();
  auth.onAuthStateChange.mockReset().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); });

it.each([
  ["EQUIPO@pizza.test", "42"],
  ["diferente@pizza.test", null],
])("chooses the invitation's restaurant only after authenticating %s", async (authenticatedEmail, expectedBusiness) => {
  const session = { user: { id: "member", email: authenticatedEmail }, access_token: "test-token" };
  let complete!: () => void;
  auth.signInWithPassword.mockImplementation(() => new Promise(resolve => {
    complete = () => resolve({ data: { user: session.user, session } });
  }));
  sessionStorage.setItem("impulsa.businessId", "15");
  sessionStorage.setItem("impulsa.branchId", "91");
  const observedScope: (string | null)[] = [];
  const { result } = renderHook(() => {
    const state = useAuth();
    if (state.user) observedScope.push(sessionStorage.getItem("impulsa.businessId"));
    return state;
  }, { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.loading).toBe(false));
  let login!: Promise<void>;
  act(() => { login = result.current.signIn("equipo@pizza.test", "secret", 42); });
  const notifyAuthChange = auth.onAuthStateChange.mock.calls[0][0];
  act(() => notifyAuthChange("SIGNED_IN", session));
  expect(result.current.user).toBeNull();
  await act(async () => { complete(); await login; });
  expect(observedScope.length).toBeGreaterThan(0);
  expect(observedScope.every(scope => scope === expectedBusiness)).toBe(true);
  expect(sessionStorage.getItem("impulsa.branchId")).toBeNull();
});
