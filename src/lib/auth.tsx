import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { CAN_USE_DEV_AUTH } from "./runtime";
import { deviceRequest, getDeviceSession } from "./device-access";
import { friendlyAuthError } from "./auth-errors";

export { friendlyAuthError } from "./auth-errors";

type AuthState = {
  user: User | { id: string; email: string } | null;
  loading: boolean;
  canUseDevMode: boolean;
  signIn: (email: string, password: string, invitedBusinessId?: number) => Promise<void>;
  signInDev: () => void;
  signInDevice: () => Promise<void>;
  signOut: (scope?: "local" | "global") => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthState["user"]>(null);
  const [loading, setLoading] = useState(true);
  const passwordLogin = useRef({ pending: false });
  const canUseDevMode = CAN_USE_DEV_AUTH;

  useEffect(() => {
    let active = true;
    const persistedMode = localStorage.getItem("impulsa.authMode");
    if (persistedMode === "device") {
      void getDeviceSession().then((session) => {
        if (active && session.user) {
          setUser({ id: session.user.id, email: session.user.name });
          localStorage.setItem("impulsa.businessId", String(session.business_id));
          localStorage.setItem("impulsa.branchId", String(session.branch_id));
        }
      }).finally(() => { if (active) setLoading(false); }).catch(() => {});
      return () => { active = false; };
    }
    if (persistedMode === "dev" && !canUseDevMode) {
      localStorage.removeItem("impulsa.authMode");
      localStorage.removeItem("impulsa.businessId");
      localStorage.removeItem("impulsa.branchId");
      localStorage.removeItem("impulsa.devRole");
    }
    if (persistedMode === "dev" && canUseDevMode) {
      setUser({ id: "dev-owner", email: "owner@impulsa.local" });
      setLoading(false);
      return () => { active = false; };
    }
    if (!supabase) {
      setLoading(false);
      return () => { active = false; };
    }
    const initialLogin = passwordLogin.current;
    void supabase.auth.getSession()
      .then(({ data }) => {
        if (!active || initialLogin !== passwordLogin.current || localStorage.getItem("impulsa.authMode") === "device") return;
        setUser(data.session?.user || null);
        if (data.session?.access_token) localStorage.setItem("impulsa.authMode", "supabase");
      })
      .catch(() => {
        if (active && initialLogin === passwordLogin.current) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active || passwordLogin.current.pending || localStorage.getItem("impulsa.authMode") === "device") return;
      setUser(session?.user || null);
      if (session?.access_token) localStorage.setItem("impulsa.authMode", "supabase");
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [canUseDevMode]);

  // A shared terminal can be revoked or change workers in another tab while an idle view is open.
  const userId = user?.id;
  useEffect(() => {
    if (!userId || localStorage.getItem("impulsa.authMode") !== "device") return;
    let active = true;
    let checking = false;
    async function checkSession() {
      if (checking || document.visibilityState === "hidden" || localStorage.getItem("impulsa.authMode") !== "device") return;
      checking = true;
      try {
        const session = await getDeviceSession();
        if (!active || localStorage.getItem("impulsa.authMode") !== "device") return;
        if (!session.linked || !session.user) setUser(null);
        else if (session.user.id !== userId) {
          localStorage.setItem("impulsa.businessId", String(session.business_id));
          localStorage.setItem("impulsa.branchId", String(session.branch_id));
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
    if (passwordLogin.current.pending) throw new Error("El inicio de sesión ya está en curso.");
    // Supabase can notify listeners before signInWithPassword returns the authenticated identity.
    passwordLogin.current = { pending: true };
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password }).catch((caught: unknown) => {
        throw new Error(friendlyAuthError(caught));
      });
      if (error) throw new Error(friendlyAuthError(error));
      if (!data.session?.access_token || !data.user) {
        throw new Error("No pudimos completar el acceso. Inténtalo nuevamente.");
      }
      const sameEmail = data.user.email?.trim().toLowerCase() === email.trim().toLowerCase();
      localStorage.setItem("impulsa.authMode", "supabase");
      if (sameEmail && invitedBusinessId && Number.isSafeInteger(invitedBusinessId) && invitedBusinessId > 0) {
        localStorage.setItem("impulsa.businessId", String(invitedBusinessId));
      } else {
        localStorage.removeItem("impulsa.businessId");
      }
      localStorage.removeItem("impulsa.branchId");
      localStorage.removeItem("impulsa.devRole");
      setUser(data.user);
    } finally {
      passwordLogin.current.pending = false;
    }
  }

  function signInDev() {
    if (!canUseDevMode) return;
    localStorage.setItem("impulsa.authMode", "dev");
    setUser({ id: "dev-owner", email: "owner@impulsa.local" });
  }

  async function signInDevice() {
    const session = await getDeviceSession();
    if (!session.user || !session.linked) throw new Error("No se pudo confirmar la sesión por PIN");
    localStorage.setItem("impulsa.authMode", "device");
    localStorage.setItem("impulsa.businessId", String(session.business_id));
    localStorage.setItem("impulsa.branchId", String(session.branch_id));
    localStorage.removeItem("impulsa.devRole");
    setUser({ id: session.user.id, email: session.user.name });
  }

  async function signOut(scope: "local" | "global" = "global") {
    if (localStorage.getItem("impulsa.authMode") === "device") {
      const session = await getDeviceSession();
      if (session.linked) await deviceRequest("logout", {});
      setUser(null);
      return;
    }
    localStorage.removeItem("impulsa.authMode");
    localStorage.removeItem("impulsa.businessId");
    localStorage.removeItem("impulsa.branchId");
    localStorage.removeItem("impulsa.devRole");
    if (supabase) await supabase.auth.signOut({ scope });
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, loading, canUseDevMode, signIn, signInDev, signInDevice, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
