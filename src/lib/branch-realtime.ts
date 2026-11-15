import { supabase } from "./supabase";
import { API_ORIGIN, CAN_USE_DEV_AUTH } from "./runtime";
import { QueryCache } from "./query-cache";

export type BranchRealtimeNotice = { event?: string; payload?: unknown };
type Connection = { listeners: Set<(notice: BranchRealtimeNotice) => void>; stop: () => void; closeTimer?: ReturnType<typeof setTimeout> };
const scopes = new WeakMap<object, Map<number, Connection>>();
export const defaultRealtimeScope = {};

export function subscribeBranch(scope: object, branchId: number, callback: () => void, includeConnected = false, onNotice?: (notice: BranchRealtimeNotice) => void) {
  let connections = scopes.get(scope);
  if (!connections) { connections = new Map(); scopes.set(scope, connections); }
  let connection = connections.get(branchId);
  if (!connection) {
    let websocket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let generation = 0;
    const listeners = new Set<(notice: BranchRealtimeNotice) => void>();
    async function connect() {
      const current = ++generation;
      try {
        const params = new URLSearchParams();
        if (localStorage.getItem("impulsa.authMode") === "dev" && CAN_USE_DEV_AUTH) {
          params.set("dev_auth", import.meta.env.VITE_DEV_AUTH_TOKEN || "");
          params.set("user_id", "dev-owner");
          params.set("role", localStorage.getItem("impulsa.devRole") || "owner");
        } else if (localStorage.getItem("impulsa.authMode") !== "device") {
          const session = await supabase?.auth.getSession();
          if (session?.data.session?.access_token) params.set("access_token", session.data.session.access_token);
        }
        if (stopped || current !== generation) return;
        websocket = new WebSocket(`${API_ORIGIN.replace(/^http/, "ws")}/api/v1/ws/branches/${branchId}?${params}`);
        websocket.onmessage = (message) => {
          if (stopped || current !== generation) return;
          let notice: BranchRealtimeNotice = {};
          try {
            const value: unknown = JSON.parse(message.data);
            if (value && typeof value === "object") {
              const data = value as Record<string, unknown>;
              notice = { event: typeof data.event === "string" ? data.event : undefined, payload: data.payload };
            }
          } catch { /* Revalidate malformed notifications safely. */ }
          const { event } = notice;
          if (event !== "connected") {
            if (scope instanceof QueryCache) scope.invalidate();
          }
          listeners.forEach((listener) => listener(notice));
        };
        websocket.onclose = (event) => {
          if (stopped || current !== generation) return;
          if (event.code === 1008) window.dispatchEvent(new Event("pos:access-invalidated"));
          listeners.forEach((listener) => listener({ event: "disconnected" }));
          retry = setTimeout(() => void connect(), 4000);
        };
      } catch { if (!stopped && current === generation) retry = setTimeout(() => void connect(), 4000); }
    }
    const subscription = supabase?.auth.onAuthStateChange((event) => {
      if (event !== "TOKEN_REFRESHED") return;
      generation++;
      clearTimeout(retry);
      websocket?.close();
      void connect();
    });
    connection = { listeners, stop: () => {
      stopped = true; generation++; clearTimeout(retry);
      subscription?.data.subscription.unsubscribe(); websocket?.close();
    } };
    connections.set(branchId, connection);
    void connect();
  }
  const entry = connection;
  const registry = connections;
  clearTimeout(entry.closeTimer);
  const listener = (notice: BranchRealtimeNotice) => {
    if (notice.event !== "disconnected" && (notice.event !== "connected" || includeConnected)) callback();
    onNotice?.(notice);
  };
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size) entry.closeTimer = setTimeout(() => {
      if (!entry.listeners.size) { entry.stop(); registry.delete(branchId); }
    }, 0);
  };
}
