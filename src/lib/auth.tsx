import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { CAN_USE_DEV_AUTH } from "./runtime";
import { deviceRequest, getDeviceSession, hasRememberedDeviceLink } from "./device-access";
import { friendlyAuthError, isTemporaryAuthError } from "./auth-errors";

export { friendlyAuthError } from "./auth-errors";

type AuthState = {
  user: User | { id: string; email: string } | null;
  loading: boolean;
  restoreError: string | null;
  retryRestore: () => void;
  canUseDevMode: boolean;
  signIn: (email: string, password: string, invitedBusinessId?: number) => Promise<void>;
  signInDev: () => void;
  signInDevice: () => Promise<void>;
  signOut: (scope?: "local" | "global") => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

function clearTenantScope() {
  sessionStorage.removeItem("impulsa.businessId");
  sessionStorage.removeItem("impulsa.branchId");
  sessionStorage.removeItem("impulsa.scopeUserId");
  localStorage.removeItem("impulsa.devRole");
}

function bindTabAccount(userId: string) {
  const previous = sessionStorage.getItem("impulsa.scopeUserId");
  if (previous && previous !== userId) clearTenantScope();
  sessionStorage.setItem("impulsa.scopeUserId", userId);
}

function setSignedOutMode(previousMode: string | null) {
  clearTenantScope();
  // A revoked terminal must not restore an old email identity on its next reload.
  if (previousMode === "device" || hasRememberedDeviceLink()) localStorage.setItem("impulsa.authMode", "device");
  else localStorage.removeItem("impulsa.authMode");
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthState["user"]>(null);
  const [loading, setLoading] = useState(true);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const authChange = useRef({ pending: false });
  const canUseDevMode = CAN_USE_DEV_AUTH;

  useEffect(() => {
    let active = true;
    let restoreVersion = 0;
    async function restore() {
      const version = ++restoreVersion;
      const change = authChange.current;
      let mode = localStorage.getItem("impulsa.authMode");
      const current = () => active && version === restoreVersion && change === authChange.current && !change.pending
        && mode === localStorage.getItem("impulsa.authMode");
      setRestoreError(null);
      try {
        if (mode === "device") {
          const session = await getDeviceSession();
          if (!current()) return;
          if (session.linked && session.user) {
            bindTabAccount(session.user.id);
            sessionStorage.setItem("impulsa.businessId", String(session.business_id));
            sessionStorage.setItem("impulsa.branchId", String(session.branch_id));
            setUser({ id: session.user.id, email: session.user.name });
          } else {
            setSignedOutMode(mode);
            setUser(null);
          }
        } else if (mode === "dev" && canUseDevMode) {
          bindTabAccount("dev-owner");
          setUser({ id: "dev-owner", email: "owner@impulsa.local" });
        } else {
          if (mode === "dev") {
            clearTenantScope();
            localStorage.removeItem("impulsa.authMode");
            mode = null;
          }
          const result = await supabase?.auth.getSession();
          if (!current()) return;
          if (result?.error) throw result.error;
          const session = result?.data.session;
          if (session?.user) bindTabAccount(session.user.id);
          setUser(session?.user || null);
          if (session?.access_token) localStorage.setItem("impulsa.authMode", "supabase");
        }
      } catch (error) {
        if (!current()) return;
        if (isTemporaryAuthError(error)) setRestoreError(friendlyAuthError(error));
        else setUser(null);
      } finally {
        if (active && version === restoreVersion) setLoading(false);
      }
    }
    void restore();
    function onModeChanged(event: StorageEvent) {
      if (event.key !== null && event.key !== "impulsa.authMode") return;
      setLoading(true);
      setUser(null);
      void restore();
    }
    window.addEventListener("storage", onModeChanged);
    const subscription = supabase?.auth.onAuthStateChange((event, session) => {
      const mode = localStorage.getItem("impulsa.authMode");
      if (!active || authChange.current.pending || mode === "device" || mode === "dev") return;
      // The SDK can emit an empty initial event on a network error. restore() reads the actual result.
      if (event === "INITIAL_SESSION" && !session) return;
      ++restoreVersion;
      setRestoreError(null);
      if (!session && event === "SIGNED_OUT") setSignedOutMode(mode);
      if (session?.user) bindTabAccount(session.user.id);
      setUser(session?.user || null);
      if (session?.access_token) localStorage.setItem("impulsa.authMode", "supabase");
      setLoading(false);
    }).data.subscription;
    return () => {
      active = false;
      window.removeEventListener("storage", onModeChanged);
      subscription?.unsubscribe();
    };
  }, [canUseDevMode, restoreAttempt]);

  function retryRestore() {
    setLoading(true);
    setRestoreAttempt(attempt => attempt + 1);
  }

  // A shared terminal can be revoked or change workers in another tab while an idle view is open.
  const userId = user?.id;
  useEffect(() => {
    if (!userId || localStorage.getItem("impulsa.authMode") !== "device") return;
    let active = true;
    let checking = false;
    async function checkSession() {
      const change = authChange.current;
      if (checking || change.pending || document.visibilityState === "hidden" || localStorage.getItem("impulsa.authMode") !== "device") return;
      checking = true;
      try {
        const session = await getDeviceSession();
        if (!active || change !== authChange.current || localStorage.getItem("impulsa.authMode") !== "device") return;
        if (!session.linked || !session.user) {
          setSignedOutMode("device");
          setUser(null);
        }
        else if (session.user.id !== userId) {
          bindTabAccount(session.user.id);
          sessionStorage.setItem("impulsa.businessId", String(session.business_id));
          sessionStorage.setItem("impulsa.branchId", String(session.branch_id));
          setUser({ id: session.user.id, email: session.user.name });
        }
      } catch { /* A transport failure does not establish that the session was revoked. */ }
      finally { checking = false; }
    }
    const timer = window.setInterval(() => void checkSession(), 30_000);
    window.addEventListener("focus", checkSession);
    document.addEventListener("visibilitychange", checkSession);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", checkSession);
      document.removeEventListener("visibilitychange", checkSession);
    };
  }, [userId]);

  async function signIn(email: string, password: string, invitedBusinessId?: number) {
    if (!supabase) throw new Error("Supabase Auth no está configurado en este entorno.");
    if (authChange.current.pending) throw new Error("Ya hay un cambio de sesión en curso.");
    // Supabase can notify listeners before signInWithPassword returns the authenticated identity.
    authChange.current = { pending: true };
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password }).catch((caught: unknown) => {
        throw new Error(friendlyAuthError(caught));
      });
      if (error) throw new Error(friendlyAuthError(error));
      if (!data.session?.access_token || !data.user) {
        throw new Error("No pudimos completar el acceso. Inténtalo nuevamente.");
      }
      const sameEmail = data.user.email?.trim().toLowerCase() === email.trim().toLowerCase();
      bindTabAccount(data.user.id);
      localStorage.setItem("impulsa.authMode", "supabase");
      if (sameEmail && invitedBusinessId && Number.isSafeInteger(invitedBusinessId) && invitedBusinessId > 0) {
        sessionStorage.setItem("impulsa.businessId", String(invitedBusinessId));
      } else {
        sessionStorage.removeItem("impulsa.businessId");
      }
      sessionStorage.removeItem("impulsa.branchId");
      localStorage.removeItem("impulsa.devRole");
      setUser(data.user);
      setRestoreError(null);
    } finally {
      authChange.current.pending = false;
    }
  }

  function signInDev() {
    if (!canUseDevMode) return;
    bindTabAccount("dev-owner");
    localStorage.setItem("impulsa.authMode", "dev");
    setRestoreError(null);
    setUser({ id: "dev-owner", email: "owner@impulsa.local" });
  }

  async function signInDevice() {
    if (authChange.current.pending) throw new Error("Ya hay un cambio de sesión en curso.");
    authChange.current = { pending: true };
    try {
      const session = await getDeviceSession();
      if (!session.user || !session.linked) throw new Error("No se pudo confirmar la sesión por PIN");
      if (supabase) {
        const existing = await supabase.auth.getSession();
        if (existing.error) throw new Error("No se pudo comprobar la sesión anterior. Reintenta el acceso.");
        if (existing.data.session) {
          const { error } = await supabase.auth.signOut({ scope: "local" });
          if (error) throw new Error("No se pudo cerrar la sesión anterior. Reintenta el acceso.");
        }
      }
      localStorage.setItem("impulsa.authMode", "device");
      setRestoreError(null);
      bindTabAccount(session.user.id);
      sessionStorage.setItem("impulsa.businessId", String(session.business_id));
      sessionStorage.setItem("impulsa.branchId", String(session.branch_id));
      localStorage.removeItem("impulsa.devRole");
      setUser({ id: session.user.id, email: session.user.name });
    } finally {
      authChange.current.pending = false;
    }
  }

  async function signOut(scope: "local" | "global" = "local") {
    if (authChange.current.pending) throw new Error("Ya hay un cambio de sesión en curso.");
    authChange.current = { pending: true };
    try {
      const mode = localStorage.getItem("impulsa.authMode");
      if (mode === "device") {
        const session = await getDeviceSession();
        if (session.linked && session.user) await deviceRequest("logout", {});
      } else if (supabase && mode !== "dev") {
        const { error } = await supabase.auth.signOut({ scope });
        if (error) {
          const remaining = await supabase.auth.getSession();
          if (remaining.error || remaining.data.session) throw error;
          // The SDK can remove its local session even if server logout fails.
          setSignedOutMode(mode);
          setUser(null);
          if (scope === "global") throw error;
          return;
        }
      }
      setSignedOutMode(mode);
      setUser(null);
    } finally {
      authChange.current.pending = false;
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, restoreError, retryRestore, canUseDevMode, signIn, signInDev, signInDevice, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
