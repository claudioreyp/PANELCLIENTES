import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authHeaders } from "../../lib/api";
import { SettingsCard, SettingsConfirmDialog } from "./SettingsPrimitives";
import { useDirtyRegistration } from "./SettingsState";
import { createQrObservation, qrContinuityMs, type QrPhase } from "./whatsapp-qr-observation";

type Connection = {
  configured: boolean; connected: boolean; forwarding: boolean; qr: string | null;
  qrRemainingMs?: number | null;
  canDisconnect: boolean; recovering: boolean; remoteLogoutUncertain: boolean;
};

const qrPollMs = 2500;
const rotationPollMs = 1500;
const requestTimeoutMs = 10_000;
type DisplayConnection = Connection & { qrPhase: QrPhase };

// Keep only the last local's timing evidence in tab memory across POS navigation.
// A newly authorized response must match its digest before the image is offered.
let lastScope: { key: string; observation: ReturnType<typeof createQrObservation> } | undefined;
function observationFor(key: string | null) {
  if (!key) return createQrObservation();
  if (lastScope?.key !== key) lastScope = { key, observation: createQrObservation() };
  return lastScope.observation;
}

function validConnection(value: unknown): value is Connection {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return ["configured", "connected", "forwarding", "canDisconnect", "recovering", "remoteLogoutUncertain"].every(key => typeof data[key] === "boolean")
    && (data.qrRemainingMs == null || typeof data.qrRemainingMs === "number")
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

function connectionLabel(state: DisplayConnection | null) {
  if (!state) return "Consultando la conexión…";
  if (!state.configured) return "WhatsApp aún no habilitado.";
  if (state.recovering) return "Desconectando WhatsApp. Preparando un nuevo QR…";
  if (state.connected) return state.forwarding ? "WhatsApp conectado. Agente activo." : "WhatsApp vinculado. Atención pendiente de activación.";
  if (state.remoteLogoutUncertain) return "La conexión local se cerró. Revisa el dispositivo vinculado en WhatsApp y escanea el nuevo QR cuando esté disponible.";
  if (state.qrPhase === "checking") return "Comprobando que el nuevo QR siga disponible…";
  return state.qr ? "Escanea el QR desde WhatsApp → Dispositivos vinculados → Vincular un dispositivo." : "Esperando un nuevo QR del local…";
}

export function WhatsAppConnection({ businessId, branchId, branchName, userId }: {
  businessId: number; branchId: number; branchName: string; userId?: string;
}) {
  const [state, setState] = useState<DisplayConnection | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const scopeKey = userId && globalThis.crypto?.subtle ? JSON.stringify([userId, businessId, branchId]) : null;
  const observation = useMemo(() => observationFor(scopeKey), [scopeKey]);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  useDirtyRegistration({ dirty: false, saving: busy, save: null });
  useLayoutEffect(() => () => { read.current?.abort(); write.current?.abort(); }, [businessId, branchId, observation]);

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
      const startedAt = performance.now();
      let delay: number | null = 5000;
      try {
        const response = await qrRequest(businessId, branchId, "state", controller.signal);
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          delay = null;
          observation.reset();
          setState(null); setConfirming(false); setReadError("La sesión no tiene acceso al WhatsApp de este local."); return;
        }
        if (!response.ok) throw new Error();
        const next: unknown = await response.json();
        if (!validConnection(next)) throw new Error();
        if (controller.signal.aborted) return;
        const qr = next.configured && !next.connected && !next.recovering ? next.qr : null;
        const identity = qr && scopeKey
          ? new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(qr))).join(",")
          : qr;
        if (controller.signal.aborted) return;
        window.clearTimeout(qrExpiry);
        const received = performance.now();
        const verified = observation.observe(identity, startedAt, received, next.qrRemainingMs);
        setReadError("");
        setState({ ...next, qr: verified.phase === "ready" ? qr : null, qrPhase: verified.phase });
        if (verified.hideAt !== undefined) {
          const visibleFor = Math.min(qrContinuityMs, verified.hideAt - received);
          qrExpiry = window.setTimeout(() => setState(current => current?.qr ? { ...current, qr: null, qrPhase: "waiting" } : current), visibleFor);
        }
        if (!next.configured || !next.canDisconnect || next.recovering) setConfirming(false);
        delay = qrPollMs;
        if (next.connected || !next.configured) delay = 15_000;
        else if (qr && verified.phase === "waiting") delay = rotationPollMs;
        else if (verified.checkAt !== undefined) delay = Math.max(0, Math.min(qrPollMs, verified.checkAt - received));
      } catch {
        if (!controller.signal.aborted) { observation.reset(); setState(null); setConfirming(false); setReadError("No se pudo consultar el estado de WhatsApp."); }
      } finally {
        if (read.current === controller) read.current = null;
        if (active && !controller.signal.aborted && !document.hidden && delay !== null) timer = window.setTimeout(poll, delay);
      }
    }
    function recheck() {
      window.clearTimeout(timer);
      window.clearTimeout(qrExpiry);
      read.current?.abort();
      observation.reset();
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
  }, [businessId, branchId, busy, refresh, observation, scopeKey]);

  function refreshState() {
    read.current?.abort();
    setState(null); setReadError(""); setConfirming(false); setRefresh(value => value + 1);
  }

  async function disconnect() {
    if (write.current || !state?.canDisconnect || state.recovering) return;
    const controller = new AbortController();
    write.current = controller;
    read.current?.abort();
    observation.reset();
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
    {state?.configured && !state.connected && !state.recovering && state.qr && <>
      <img key={state.qr} className="agent-connection-qr" src={state.qr} alt={`QR para vincular WhatsApp a ${branchName}`} />
      <button type="button" className="button button-secondary" onClick={() => {
        observation.skip(); refreshState();
      }}>Esperar otro QR</button>
    </>}
    {readError && <button type="button" className="button button-secondary" onClick={refreshState}>Actualizar estado</button>}
    {canDisconnect && <button type="button" className="button button-secondary" onClick={() => setConfirming(true)}>Desconectar WhatsApp</button>}
    {confirming && canDisconnect && <SettingsConfirmDialog title="Desconectar WhatsApp"
      detail={`Se cerrará la sesión de WhatsApp de ${branchName}. Después podrás escanear el nuevo QR con otro número.`}
      confirmLabel="Desconectar" cancelLabel="Cancelar" danger onCancel={() => setConfirming(false)} onConfirm={() => void disconnect()} />}
  </SettingsCard>;
}
