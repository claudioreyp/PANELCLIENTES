import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, isUnauthorizedError } from "./api";
import { useAuth } from "./auth";
import { TableZoneSessionProvider } from "./table-zone-session";
import { QuerySessionProvider } from "./query-session";
import type { Branch, RestaurantContext } from "../types";

type TenantState = {
  context: RestaurantContext | null;
  branch: Branch | null;
  loading: boolean;
  error: string | null;
  selectBranch: (branchId: number) => void;
  switchingBranch: boolean;
  branchSwitchError: string | null;
  refresh: () => Promise<void>;
};

const TenantContext = createContext<TenantState | null>(null);
const CONNECTION_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;

function isConnectionError(value: unknown) {
  return Boolean(
    value
    && typeof value === "object"
    && "status" in value
    && Number((value as { status?: unknown }).status) === 0,
  );
}

export function TenantProvider({ children }: { children: ReactNode }) {
  const { user, signOut } = useAuth();
  const userId = user?.id;
  const requestVersion = useRef(0);
  const accessCheck = useRef({ attempted: false, pending: false, blocked: false });
  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;
  const [context, setContext] = useState<RestaurantContext | null>(null);
  const [branch, setBranch] = useState<Branch | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connectionRetryAttempt, setConnectionRetryAttempt] = useState(0);
  const switchPending = useRef(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [branchSwitchError, setBranchSwitchError] = useState<string | null>(null);

  const loadContext = useCallback(async () => {
    if (!userId) return;
    const version = ++requestVersion.current;
    setLoading(true);
    try {
      const next = await api<RestaurantContext>("/context");
      if (version !== requestVersion.current) return;
      const allowedBranches = next.branch_ids;
      const branches = allowedBranches ? next.branches.filter(item => allowedBranches.includes(item.id)) : next.branches;
      setContext({ ...next, branches });
      sessionStorage.setItem("impulsa.businessId", String(next.business.id));
      const stored = Number(sessionStorage.getItem("impulsa.branchId"));
      const selected = branches.find(item => item.id === stored)
        ?? branches.find(item => item.id === next.preferred_branch_id)
        ?? branches.reduce<Branch | null>((first, item) => !first || item.id < first.id ? item : first, null);
      setBranch(selected);
      if (selected) sessionStorage.setItem("impulsa.branchId", String(selected.id));
      else sessionStorage.removeItem("impulsa.branchId");
      setError(null);
      setConnectionRetryAttempt(0);
    } catch (caught) {
      if (version !== requestVersion.current) return;
      if (isUnauthorizedError(caught)) {
        setContext(null);
        setBranch(null);
        setError(null);
        setConnectionRetryAttempt(0);
        try {
          await signOutRef.current("local");
        } catch {
          if (version === requestVersion.current) setError("No se pudo cerrar la sesión. Revisa tu conexión y vuelve a intentarlo.");
        }
        return;
      }
      if (caught && typeof caught === "object" && "status" in caught && caught.status === 403) {
        setContext(null);
        setBranch(null);
      }
      setConnectionRetryAttempt((current) => (
        isConnectionError(caught)
          ? Math.min(current + 1, CONNECTION_RETRY_DELAYS_MS.length + 1)
          : 0
      ));
      setError(caught instanceof Error ? caught.message : "No se pudo cargar el restaurante");
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [userId]);

  const refresh = useCallback(async () => {
    accessCheck.current = { attempted: false, pending: false, blocked: false };
    setConnectionRetryAttempt(0);
    await loadContext();
  }, [loadContext]);

  useEffect(() => {
    const requests = requestVersion;
    setBranchSwitchError(null);
    if (userId) void refresh();
    else {
      setContext(null);
      setBranch(null);
      setLoading(false);
      setConnectionRetryAttempt(0);
    }
    return () => { requests.current++; };
  }, [userId, refresh]);

  useEffect(() => {
    const checkAccess = () => {
      const check = accessCheck.current;
      if (!userId || check.pending || check.blocked) return;
      // Remounting a denied resource must not trigger an endless context reload.
      // A second failure pauses the workspace until an explicit access refresh.
      if (check.attempted) {
        check.blocked = true;
        requestVersion.current++;
        setContext(null);
        setBranch(null);
        setLoading(false);
        setConnectionRetryAttempt(0);
        setError("No pudimos verificar los permisos. Actualiza el acceso para continuar o vuelve a iniciar sesión.");
        return;
      }
      check.attempted = true;
      check.pending = true;
      setConnectionRetryAttempt(0);
      void loadContext().finally(() => { check.pending = false; });
    };
    window.addEventListener("pos:access-invalidated", checkAccess);
    return () => window.removeEventListener("pos:access-invalidated", checkAccess);
  }, [loadContext, userId]);

  useEffect(() => {
    if (!user || !error || connectionRetryAttempt < 1 || connectionRetryAttempt > CONNECTION_RETRY_DELAYS_MS.length) {
      return undefined;
    }
    const timer = window.setTimeout(
      () => void loadContext(),
      CONNECTION_RETRY_DELAYS_MS[connectionRetryAttempt - 1],
    );
    return () => window.clearTimeout(timer);
  }, [connectionRetryAttempt, error, loadContext, user]);

  async function selectBranch(branchId: number) {
    const selected = context?.branches.find(item => item.id === branchId);
    if (!selected || selected.id === branch?.id || switchPending.current) return;
    const version = requestVersion.current;
    switchPending.current = true;
    setSwitchingBranch(true);
    setBranchSwitchError(null);
    try {
      await api(`/context/preferred-branch/${branchId}`, { method: "PUT" });
      if (version !== requestVersion.current) return;
      sessionStorage.setItem("impulsa.branchId", String(selected.id));
      setBranch(selected);
    } catch (cause) {
      if (version === requestVersion.current) {
        setBranchSwitchError(cause instanceof Error ? cause.message : "No se pudo cambiar de sucursal. Vuelve a intentarlo.");
      }
    } finally {
      switchPending.current = false;
      setSwitchingBranch(false);
    }
  }

  return (
    <TenantContext.Provider value={{ context, branch, loading, error, selectBranch, switchingBranch, branchSwitchError, refresh }}>
      {user ? <TableZoneSessionProvider key={user.id}><QuerySessionProvider key={JSON.stringify([user.id, context?.business.id, branch?.id, context?.role, context?.roles, context?.branch_ids, context?.cash_register_ids])}>{children}</QuerySessionProvider></TableZoneSessionProvider> : children}
    </TenantContext.Provider>
  );
}

export function useTenant() {
  const value = useContext(TenantContext);
  if (!value) throw new Error("useTenant must be used inside TenantProvider");
  return value;
}
