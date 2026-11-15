import { AlertCircle, Play, Volume2, VolumeX } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { defaultRealtimeScope, subscribeBranch } from "../lib/branch-realtime";
import { INITIAL_VOICE_STATE, OrderVoiceController } from "../lib/order-voice-controller";
import { useQuerySession } from "../lib/query-session";
import "./order-voice-alerts.css";

export function OrderVoiceAlerts({ businessId, branchId }: { businessId: number; branchId: number }) {
  const cache = useQuerySession();
  const [state, setState] = useState(INITIAL_VOICE_STATE);
  const [open, setOpen] = useState(false);
  const controller = useRef<OrderVoiceController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const statusId = useId();

  useEffect(() => {
    const observer = new OrderVoiceController({ businessId, branchId }, setState);
    controller.current = observer;
    observer.start();
    const unsubscribe = subscribeBranch(cache ?? defaultRealtimeScope, branchId, () => {}, true, (notice) => observer.notice(notice));
    const refresh = () => { if (document.visibilityState !== "hidden") void observer.refresh(true); };
    const storage = () => observer.storageChanged();
    const timer = setInterval(() => void observer.refresh(), 15_000);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("storage", storage);
    return () => {
      observer.stop();
      if (controller.current === observer) controller.current = null;
      unsubscribe();
      clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("storage", storage);
    };
  }, [businessId, branchId, cache]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [open]);

  const needsActivation = !state.enabled || state.blocked;
  return (
    <div className="order-voice-alerts" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={`order-voice-trigger ${state.enabled && !state.blocked ? "is-active" : ""}`}
        disabled={state.busy}
        aria-label={needsActivation ? "Activar sonido" : "Avisos de voz activos"}
        aria-describedby={statusId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (needsActivation) { setOpen(true); void controller.current?.activate(); }
          else setOpen((value) => !value);
        }}
      >
        {state.error ? <AlertCircle aria-hidden="true" /> : state.enabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
        <span>{state.busy ? "Probando…" : needsActivation ? "Activar sonido" : "Sonido activo"}</span>
      </button>
      <span id={statusId} className="order-voice-sr" role="status">{state.error || (state.syncing ? "Actualizando avisos de pedidos." : state.enabled ? "Avisos de voz activados para esta sucursal." : "Los avisos de voz están silenciados en este equipo.")}</span>
      {open && (
        <section id={panelId} className="order-voice-panel" aria-label="Avisos de voz">
          <strong>Avisos de voz</strong>
          <p>Escucha los pedidos de WhatsApp y las nuevas capturas Yape de esta sucursal.</p>
          {state.error && <p className="order-voice-error" role="alert">{state.error}</p>}
          {state.syncing && <p className="order-voice-sync" role="status">Preparando los avisos. El historial no sonará.</p>}
          <div className="order-voice-actions">
            <button type="button" className="button button-secondary" disabled={state.busy} onClick={() => void controller.current?.test()}><Play aria-hidden="true" /> Probar sonido</button>
            {state.enabled && <button type="button" className="button button-ghost" onClick={() => void controller.current?.silence()}><VolumeX aria-hidden="true" /> Silenciar avisos</button>}
          </div>
          {state.error && !state.blocked && state.enabled && <button type="button" className="order-voice-retry" onClick={() => void controller.current?.refresh(true)}>Actualizar avisos</button>}
          <small>Mantén el POS abierto y el volumen del equipo encendido.</small>
        </section>
      )}
    </div>
  );
}
