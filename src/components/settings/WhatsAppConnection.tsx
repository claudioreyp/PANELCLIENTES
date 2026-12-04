import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { authHeaders } from "../../lib/api";
import { SettingsCard, SettingsConfirmDialog } from "./SettingsPrimitives";
import { useDirtyRegistration } from "./SettingsState";

type Connection = {
  configured: boolean; connected: boolean; forwarding: boolean; qr: string | null;
  canDisconnect: boolean; recovering: boolean; remoteLogoutUncertain: boolean;
};

const qrPollMs = 2500;
const requestTimeoutMs = 10_000;
// Allow a full poll, including network latency, before withdrawing an unverified image.
const qrFreshMs = requestTimeoutMs + 2 * qrPollMs;

function validConnection(value: unknown): value is Connection {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return ["configured", "connected", "forwarding", "canDisconnect", "recovering", "remoteLogoutUncertain"].every(key => typeof data[key] === "boolean")
    && (data.qr === null || (typeof data.qr === "string" && data.qr.length < 500_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(data.qr)));
}

async function qrRequest(businessId: number, branchId: number, action: "state" | "disconnect", signal: AbortSignal) {
  const headers = await authHeaders();
  signal.throwIfAborted();
  if (!headers.Authorization || headers["X-Business-Id"] !== String(businessId) || headers["X-Branch-Id"] !== String(branchId)) {
    throw new Error("La sesión de este local cambió.");
  }
  return fetch(`/whatsapp-qr/${action}`, {
    method: action === "state" ? "GET" : "POST", headers, credentials: "omit", cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
  });
}

function connectionLabel(state: Connection | null, awaitingDifferentQr: boolean) {
  if (!state) return "Consultando la conexión…";
  if (!state.configured) return "WhatsApp aún no habilitado.";
  if (state.recovering) return "Desconectando WhatsApp. Preparando un nuevo QR…";
  if (state.connected) return state.forwarding ? "WhatsApp conectado. Agente activo." : "WhatsApp vinculado. Atención pendiente de activación.";
  if (awaitingDifferentQr) return "Esperando un QR distinto del anterior…";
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
  const [skippedQr, setSkippedQr] = useState<string | null>(null);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  useDirtyRegistration({ dirty: false, saving: busy, save: null });
  useLayoutEffect(() => () => { read.current?.abort(); write.current?.abort(); }, [businessId, branchId]);

  useEffect(() => {
    let active = true;
    let timer: number;
    let qrExpiry: number;
    async function poll() {
      if (!active || busy || write.current || document.hidden) return;
      if (!navigator.onLine) {
        setReadError("Sin conexión a internet. El QR se actualizará al reconectarte.");
        return;
      }
      const controller = new AbortController();
      read.current = controller;
      const startedAt = Date.now();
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
        window.clearTimeout(qrExpiry);
        const usableQr = Date.now() - startedAt < qrFreshMs ? next.qr : null;
        if (next.connected || !next.configured) setSkippedQr(null);
        else if (usableQr) setSkippedQr(previous => previous === usableQr ? previous : null);
        setReadError("");
        setState({ ...next, qr: usableQr });
        if (usableQr) {
          qrExpiry = window.setTimeout(() => setState(current => current?.qr ? { ...current, qr: null } : current), qrFreshMs);
        }
        if (!next.configured || !next.canDisconnect || next.recovering) setConfirming(false);
        delay = next.connected || !next.configured ? 15_000 : qrPollMs;
      } catch {
        if (!controller.signal.aborted) { setState(null); setConfirming(false); setReadError("No se pudo consultar el estado de WhatsApp."); }
      } finally {
        if (read.current === controller) read.current = null;
        if (active && !controller.signal.aborted && !document.hidden && delay !== null) timer = window.setTimeout(poll, delay);
      }
    }
    function recheck() {
      window.clearTimeout(timer);
      window.clearTimeout(qrExpiry);
      read.current?.abort();
      setState(null); setReadError(""); setConfirming(false);
      if (!document.hidden) void poll();
    }
    function restored(event: PageTransitionEvent) { if (event.persisted) recheck(); }
    void poll();
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("online", recheck);
    window.addEventListener("offline", recheck);
    window.addEventListener("pageshow", restored);
    return () => {
      active = false; window.clearTimeout(timer); window.clearTimeout(qrExpiry); read.current?.abort();
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("online", recheck); window.removeEventListener("offline", recheck);
      window.removeEventListener("pageshow", restored);
    };
  }, [businessId, branchId, busy, refresh]);

  function refreshState() {
    read.current?.abort();
    setState(null); setReadError(""); setConfirming(false); setRefresh(value => value + 1);
  }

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
  const availableQr = state?.qr !== skippedQr ? state?.qr : null;
  return <SettingsCard title="Conexión de WhatsApp">
    <p role="status">{busy ? "Desconectando WhatsApp…" : readError || connectionLabel(state, Boolean(skippedQr))}</p>
    {actionError && <p role="alert">{actionError}</p>}
    {state?.configured && !state.connected && !state.recovering && availableQr && <>
      <img key={availableQr} className="agent-connection-qr" src={availableQr} alt={`QR para vincular WhatsApp a ${branchName}`} />
      <button type="button" className="button button-secondary" onClick={() => {
        setSkippedQr(availableQr); refreshState();
      }}>Esperar otro QR</button>
    </>}
    {readError && <button type="button" className="button button-secondary" onClick={refreshState}>Actualizar estado</button>}
    {canDisconnect && <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Desconectar WhatsApp</button>}
    {confirming && canDisconnect && <SettingsConfirmDialog title="Desconectar WhatsApp"
      detail={`Se cerrará la sesión de WhatsApp de ${branchName}. Después podrás escanear el nuevo QR con otro número.`}
      confirmLabel="Desconectar" cancelLabel="Cancelar" danger onCancel={() => setConfirming(false)} onConfirm={() => void disconnect()} />}
  </SettingsCard>;
}
