import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { authHeaders } from "../../lib/api";
import { SettingsCard, SettingsConfirmDialog } from "./SettingsPrimitives";
import { useDirtyRegistration } from "./SettingsState";

type Connection = {
  configured: boolean; connected: boolean; forwarding: boolean; qr: string | null;
  canDisconnect: boolean; recovering: boolean; remoteLogoutUncertain: boolean;
};

function validConnection(value: unknown): value is Connection {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return ["configured", "connected", "forwarding", "canDisconnect", "recovering", "remoteLogoutUncertain"].every(key => typeof data[key] === "boolean")
    && (data.qr === null || (typeof data.qr === "string" && data.qr.length < 500_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(data.qr)));
}

async function qrRequest(businessId: number, branchId: number, action: "state" | "disconnect", signal: AbortSignal) {
  const headers = await authHeaders();
  if (!headers.Authorization || headers["X-Business-Id"] !== String(businessId) || headers["X-Branch-Id"] !== String(branchId)) {
    throw new Error("La sesión de este local cambió.");
  }
  return fetch(`/whatsapp-qr/${action}`, {
    method: action === "state" ? "GET" : "POST", headers, credentials: "omit", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
}

function connectionLabel(state: Connection | null) {
  if (!state) return "Consultando la conexión…";
  if (!state.configured) return "WhatsApp aún no habilitado.";
  if (state.recovering) return "Desconectando WhatsApp. Preparando un nuevo QR…";
  if (state.connected) return state.forwarding ? "WhatsApp conectado. Agente activo." : "WhatsApp vinculado. Atención pendiente de activación.";
  if (state.remoteLogoutUncertain) return "La conexión local se cerró. Revisa el dispositivo vinculado en WhatsApp y escanea el nuevo QR cuando esté disponible.";
  return state.qr ? "Escanea el QR desde WhatsApp → Dispositivos vinculados → Vincular un dispositivo." : "WhatsApp desconectado. Esperando el QR…";
}

export function WhatsAppConnection({ businessId, branchId, branchName }: {
  businessId: number; branchId: number; branchName: string;
}) {
  const [state, setState] = useState<Connection | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  useDirtyRegistration({ dirty: false, saving: busy, save: null });
  useLayoutEffect(() => () => { read.current?.abort(); write.current?.abort(); }, [businessId, branchId]);

  useEffect(() => {
    let active = true;
    let timer: number;
    async function poll() {
      if (!active || busy || write.current || document.hidden) return;
      const controller = new AbortController();
      read.current = controller;
      let delay: number | null = 5000;
      try {
        const response = await qrRequest(businessId, branchId, "state", controller.signal);
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          delay = null;
          setState(null); setConfirming(false); setReadError("La sesión no tiene acceso al WhatsApp de este local."); return;
        }
        if (!response.ok) throw new Error();
        const next: unknown = await response.json();
        if (!validConnection(next)) throw new Error();
        if (controller.signal.aborted) return;
        setReadError(""); setState(next);
        if (!next.configured || !next.canDisconnect || next.recovering) setConfirming(false);
        delay = next.connected || !next.configured ? 15_000 : 2500;
      } catch {
        if (!controller.signal.aborted) { setState(null); setConfirming(false); setReadError("No se pudo consultar el estado de WhatsApp."); }
      } finally {
        if (read.current === controller) read.current = null;
        if (active && !controller.signal.aborted && !document.hidden && delay !== null) timer = window.setTimeout(poll, delay);
      }
    }
    function visibility() {
      window.clearTimeout(timer);
      read.current?.abort();
      setState(null); setConfirming(false);
      if (!document.hidden) void poll();
    }
    void poll();
    document.addEventListener("visibilitychange", visibility);
    return () => { active = false; window.clearTimeout(timer); read.current?.abort(); document.removeEventListener("visibilitychange", visibility); };
  }, [businessId, branchId, busy, refresh]);

  async function disconnect() {
    if (write.current || !state?.canDisconnect || state.recovering) return;
    const controller = new AbortController();
    write.current = controller;
    read.current?.abort();
    setBusy(true); setState(null); setConfirming(false); setActionError(""); setReadError("");
    try {
      const response = await qrRequest(businessId, branchId, "disconnect", controller.signal);
      if (response.status !== 202) throw new Error();
    } catch {
      if (!controller.signal.aborted) setActionError("No se pudo confirmar la desconexión. Revisa el estado antes de volver a intentarlo.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (write.current === controller) write.current = null;
    }
  }

  const canDisconnect = state?.configured && state.canDisconnect && !state.recovering;
  return <SettingsCard title="Conexión de WhatsApp">
    <p role="status">{busy ? "Desconectando WhatsApp…" : readError || connectionLabel(state)}</p>
    {actionError && <p role="alert">{actionError}</p>}
    {state?.configured && !state.connected && !state.recovering && state.qr &&
      <img className="agent-connection-qr" src={state.qr} alt={`QR para vincular WhatsApp a ${branchName}`} />}
    {readError && <button type="button" className="button button-secondary" onClick={() => setRefresh(value => value + 1)}>Actualizar estado</button>}
    {canDisconnect && <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Desconectar WhatsApp</button>}
    {confirming && canDisconnect && <SettingsConfirmDialog title="Desconectar WhatsApp"
      detail={`Se cerrará la sesión de WhatsApp de ${branchName}. Después podrás escanear el nuevo QR con otro número.`}
      confirmLabel="Desconectar" cancelLabel="Cancelar" danger onCancel={() => setConfirming(false)} onConfirm={() => void disconnect()} />}
  </SettingsCard>;
}
