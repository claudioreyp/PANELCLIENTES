import {
  Banknote,
  Clock3,
  CreditCard,
  Globe2,
  Landmark,
  Layers3,
  LoaderCircle,
  Smartphone,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { DialogPortal, useDialogSurface } from "../lib/dialog";
import {
  buildCheckoutPaymentPlan,
  normalizeCheckoutPaymentMethods,
  paymentMethodLabel,
  type CheckoutMode,
  type CheckoutPaymentMethod,
  type CheckoutPaymentPlan,
  type CheckoutTenderValues,
} from "../lib/order-checkout";
import type { Branch } from "../types";
import { Money } from "./ui";

type Register = { id: number; name: string; active: boolean };
type CashSession = { id: number; register_id: number; status: string };

export type NewOrderCheckoutSelection = {
  registerId?: number;
  deferPayment: boolean;
  mode: CheckoutMode;
  plan: CheckoutPaymentPlan;
};

type NewOrderPaymentModalProps = {
  branch: Branch;
  total: number;
  busy: boolean;
  assignedRegisterIds?: number[] | null;
  requiredRegisterId?: number | null;
  tableCheckout?: boolean;
  allowDeferredPayment?: boolean;
  forceDeferredPayment?: boolean;
  deferredReason?: string;
  allowCombinedPayment?: boolean;
  allowedMethods?: readonly CheckoutPaymentMethod[];
  recovering?: boolean;
  helperText?: string;
  onClose: () => void;
  onConfirm: (selection: NewOrderCheckoutSelection) => void;
};

const methodDescriptions: Record<CheckoutPaymentMethod, string> = {
  cash: "Registra lo recibido y calcula el cambio.",
  card: "Cobro presencial con tarjeta.",
  yape: "Pago confirmado por el operador en Yape.",
  plin: "Pago confirmado por el operador en Plin.",
  transfer: "Transferencia bancaria verificada.",
  online: "Pago confirmado por un canal digital.",
};

function MethodIcon({ method }: { method: CheckoutPaymentMethod }) {
  if (method === "cash") return <Banknote aria-hidden="true" />;
  if (method === "card") return <CreditCard aria-hidden="true" />;
  if (method === "transfer") return <Landmark aria-hidden="true" />;
  if (method === "online") return <Globe2 aria-hidden="true" />;
  return <Smartphone aria-hidden="true" />;
}

export function NewOrderPaymentModal({
  branch,
  total,
  busy,
  assignedRegisterIds,
  requiredRegisterId,
  tableCheckout = false,
  allowDeferredPayment = true,
  forceDeferredPayment = false,
  deferredReason,
  allowCombinedPayment = true,
  allowedMethods,
  recovering = false,
  helperText,
  onClose,
  onConfirm,
}: NewOrderPaymentModalProps) {
  const titleId = useId();
  const errorId = useId();
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  const modeSectionRef = useRef<HTMLElement | null>(null);
  const cashContextRef = useRef<HTMLDivElement | null>(null);
  const [deferPayment, setDeferPayment] = useState(false);
  const deferred = forceDeferredPayment || deferPayment;
  const [mode, setMode] = useState<CheckoutMode>(null);
  const [tenders, setTenders] = useState<CheckoutTenderValues>({});
  const [submitted, setSubmitted] = useState(false);
  const [cashLoading, setCashLoading] = useState(!forceDeferredPayment);
  const [cashLoadError, setCashLoadError] = useState(false);
  const [cashReadAttempt, setCashReadAttempt] = useState(0);
  const [registers, setRegisters] = useState<Register[]>([]);
  const [cashSessions, setCashSessions] = useState<CashSession[]>([]);
  const [chosenRegister, setChosenRegister] = useState<number | null>(null);
  const [cashSessionId, setCashSessionId] = useState<number | null>(null);
  const methods = normalizeCheckoutPaymentMethods(branch.accepted_payment_methods || []).filter(method => !allowedMethods || allowedMethods.includes(method));
  const activeRegisterId = requiredRegisterId ?? (registers.length === 1 ? registers[0].id : chosenRegister);
  const activeRegister = registers.find(register => register.id === activeRegisterId);
  const registerSessions = cashSessions.filter(session => session.register_id === activeRegisterId);
  const selectedSession = registerSessions.find(session => session.id === cashSessionId) || (registerSessions.length === 1 ? registerSessions[0] : null);
  const requiresRegister = Boolean(tableCheckout || assignedRegisterIds || requiredRegisterId || registers.length > 1);
  const registerError = requiresRegister && !activeRegister;
  const canCombine = allowCombinedPayment && methods.length > 1;
  const locked = busy || recovering;
  const plan = buildCheckoutPaymentPlan({
    total,
    mode,
    tenders,
    cashSessionId: selectedSession?.id ?? null,
    cashSessionRequired: registerSessions.length > 1,
  });
  const cashChange = Math.max(0, Number(tenders.cash || 0) - total);
  const usesCash = mode === "cash" || (mode === "multiple" && Number(tenders.cash || 0) > 0);
  const showPlanError = !deferred
    && Boolean(plan.error)
    && (submitted || (mode === "multiple" && plan.error?.includes("exceder el total")));
  const nonCashAllocationError = showPlanError && mode === "multiple" && plan.error?.includes("medios distintos al efectivo");
  const cashAllocationError = showPlanError && (mode === "cash" || (mode === "multiple" && !nonCashAllocationError));
  const cashSessionError = showPlanError && usesCash && plan.error?.includes("Selecciona la caja");
  const cashAmountError = cashAllocationError && !cashSessionError;

  const surfaceRef = useDialogSurface(() => {
    if (!locked) onClose();
  });

  useEffect(() => {
    if (forceDeferredPayment) return;
    const controller = new AbortController();
    const { signal } = controller;
    setCashLoading(true);
    setCashLoadError(false);
    Promise.all([
      api<Register[]>(`/cash/registers?branch_id=${branch.id}`, { signal }),
      api<CashSession[]>(`/cash/sessions?branch_id=${branch.id}&status=open`, { signal }),
    ])
      .then(([nextRegisters, nextSessions]) => {
        if (signal.aborted) return;
        const openSessions = nextSessions.filter((session) => session.status === "open");
        const permitted = nextRegisters.filter(register => register.active !== false && (!assignedRegisterIds || assignedRegisterIds.includes(register.id)));
        setRegisters(permitted);
        setCashSessions(openSessions);
        setCashSessionId(openSessions.length === 1 ? openSessions[0].id : null);
      })
      .catch(() => {
        if (!signal.aborted) setCashLoadError(true);
      })
      .finally(() => {
        if (!signal.aborted) setCashLoading(false);
      });
    return () => controller.abort();
  }, [branch.id, assignedRegisterIds, forceDeferredPayment, cashReadAttempt]);

  useEffect(() => {
    if (!showPlanError) return;
    const frame = window.requestAnimationFrame(() => {
      errorRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [plan.error, showPlanError]);

  useEffect(() => {
    if (mode !== "cash" && mode !== "multiple") return;
    const frame = window.requestAnimationFrame(() => {
      modeSectionRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode]);

  useEffect(() => {
    if (!usesCash || Number(tenders.cash || 0) <= 0) return;
    const frame = window.requestAnimationFrame(() => {
      cashContextRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [tenders.cash, usesCash]);

  function changeTender(method: CheckoutPaymentMethod, value: string) {
    setTenders((current) => ({ ...current, [method]: value === "" ? 0 : Number(value) }));
    setSubmitted(false);
  }

  function submit() {
    if (forceDeferredPayment) {
      onConfirm({ deferPayment: true, mode: null, plan: { payments: [], change: 0, error: null } });
      return;
    }
    if (recovering) {
      onConfirm({ deferPayment: false, mode, plan, ...(activeRegisterId ? { registerId: activeRegisterId } : {}) });
      return;
    }
    if (deferPayment) {
      onConfirm({ deferPayment: true, mode: null, plan: { payments: [], change: 0, error: null } });
      return;
    }
    setSubmitted(true);
    if (plan.error || registerError || cashLoading || cashLoadError) {
      window.requestAnimationFrame(() => {
        errorRef.current?.scrollIntoView({ block: "nearest" });
        errorRef.current?.focus();
      });
      return;
    }
    onConfirm({ deferPayment: false, mode, plan, ...(activeRegisterId ? { registerId: activeRegisterId } : {}) });
  }

  const selectedCashSession = selectedSession;
  const selectedRegister = registers.find((register) => register.id === selectedCashSession?.register_id);
  const registerPicker = <label className="new-order-cash-session">Caja del cobro
    <select className="pos-register-select" disabled={locked || Boolean(requiredRegisterId) || registers.length < 2} value={activeRegisterId || ""} onChange={event => { setChosenRegister(Number(event.target.value) || null); setCashSessionId(null); }}>
      <option value="">{cashLoading ? "Consultando cajas…" : registers.length ? "Selecciona una caja" : "Sin cajas disponibles"}</option>
      {registers.map(register => <option key={register.id} value={register.id}>{register.name}</option>)}
    </select>
  </label>;
  const canChooseTableRegister = requiredRegisterId == null && registers.length > 1;
  const tableRegisterReady = tableCheckout && !deferred && !cashLoading && !cashLoadError;

  return (
    <DialogPortal>
      <div className="new-order-payment-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !locked && onClose()}>
        <section ref={surfaceRef} className="new-order-payment-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy} tabIndex={-1}>
          <header className="new-order-payment-summary">
            <button className="icon-button" aria-label="Cerrar cobro" onClick={onClose} disabled={locked}><X /></button>
            <span id={titleId}>Cobrar al cliente</span>
            <strong><Money value={total} /></strong>
            <small>{helperText || deferredReason || (forceDeferredPayment ? "Importe de los productos. El envío está por cotizar." : "Si registras el pago, el pedido se enviará directamente a cocina.")}</small>
          </header>

          <div className="new-order-payment-content">
            {(allowDeferredPayment || forceDeferredPayment) && <label className={`new-order-defer-payment ${deferred ? "selected" : ""}`}>
              <input
                data-dialog-initial-focus={!forceDeferredPayment || undefined}
                type="checkbox"
                disabled={locked || forceDeferredPayment}
                checked={deferred}
                onChange={(event) => {
                  setDeferPayment(event.target.checked);
                  setSubmitted(false);
                }}
              />
              <Clock3 aria-hidden="true" />
              <span><strong>Cobrar después</strong><small>Se enviará la comanda a cocina y el pago quedará pendiente.</small></span>
            </label>}

            {forceDeferredPayment && !deferredReason && <p className="new-order-delivery-payment-warning" role="note"><TriangleAlert aria-hidden="true" /><span>Agrega un costo de envío para poder cobrar al momento.</span></p>}

            {!deferred && (tableCheckout || !usesCash) && cashLoading && <p role="status">Consultando cajas…</p>}
            {tableRegisterReady && canChooseTableRegister && registerPicker}
            {tableRegisterReady && !canChooseTableRegister && (activeRegister
              ? <p className="new-order-cash-status"><Banknote aria-hidden="true" /><span>Caja del cobro · <strong>{activeRegister.name}</strong></span></p>
              : <p className="new-order-payment-error" role="alert">{requiredRegisterId != null ? "La caja asignada a esta cuenta no está disponible." : "No tienes cajas disponibles en esta sucursal."}</p>
            )}
            {!deferred && (
              <fieldset className="new-order-payment-methods" disabled={locked}>
                <legend>Método de pago</legend>
                {methods.map((method, index) => (
                  <label key={method} className={mode === method ? "selected" : ""}>
                    <input data-dialog-initial-focus={!allowDeferredPayment && index === 0 ? true : undefined} type="radio" name="new-order-payment-method" checked={mode === method} onChange={() => { setMode(method); setSubmitted(false); }} />
                    <span className={`new-order-payment-method-icon method-${method}`}><MethodIcon method={method} /></span>
                    <span><strong>{paymentMethodLabel(method)}</strong><small>{methodDescriptions[method]}</small></span>
                    <i aria-hidden="true" />
                  </label>
                ))}
                {canCombine && (
                  <label className={mode === "multiple" ? "selected" : ""}>
                    <input type="radio" name="new-order-payment-method" checked={mode === "multiple"} onChange={() => { setMode("multiple"); setSubmitted(false); }} />
                    <span className="new-order-payment-method-icon method-multiple"><Layers3 aria-hidden="true" /></span>
                    <span><strong>Múltiples métodos de pago</strong><small>Distribuye el total entre los medios aceptados.</small></span>
                    <i aria-hidden="true" />
                  </label>
                )}
                {!methods.length && <p className="new-order-payment-empty">No hay métodos de pago configurados para esta sucursal.{allowDeferredPayment ? " Guarda el pedido con pago pendiente." : " Configúralos antes de cobrar."}</p>}
              </fieldset>
            )}

            {!deferred && !tableCheckout && (registers.length > 1 || requiredRegisterId != null || assignedRegisterIds != null) && registerPicker}
            {!deferred && cashLoadError && <div className="new-order-payment-error new-order-register-retry" role="alert">
              <span>No se pudieron cargar las cajas.</span>
              <button className="button button-secondary" type="button" disabled={locked} onClick={() => setCashReadAttempt(attempt => attempt + 1)}>Reintentar consulta</button>
            </div>}
            {!deferred && mode === "cash" && (
              <section ref={modeSectionRef} className="new-order-cash-entry" aria-label="Cobro en efectivo">
                <label>Cantidad recibida<input type="number" min="0" step="0.01" inputMode="decimal" value={tenders.cash || ""} onChange={(event) => changeTender("cash", event.target.value)} placeholder="S/ 0.00" disabled={locked} aria-invalid={cashAmountError || undefined} aria-describedby={cashAmountError ? errorId : undefined} /></label>
                {Number(tenders.cash || 0) >= total && <div><span>Cambio</span><strong><Money value={cashChange} /></strong></div>}
                {showPlanError && <p ref={errorRef} id={errorId} className="new-order-payment-error" role="alert" tabIndex={-1}>{plan.error}</p>}
              </section>
            )}

            {!deferred && mode === "multiple" && (
              <section ref={modeSectionRef} className="new-order-split-payment" aria-label="Distribución del cobro">
                <header><strong>Distribuye el cobro</strong><span>Total <Money value={total} /></span></header>
                {methods.map((method) => (
                  <label key={method} className={(method === "cash" ? cashAmountError : nonCashAllocationError) ? "invalid" : ""}>
                    <span className={`new-order-payment-method-icon method-${method}`}><MethodIcon method={method} /></span>
                    <span>{method === "cash" ? "Recibido en efectivo" : `Cobrado con ${paymentMethodLabel(method)}`}</span>
                    <input type="number" min="0" step="0.01" inputMode="decimal" value={tenders[method] || ""} onChange={(event) => changeTender(method, event.target.value)} placeholder="S/ 0.00" disabled={locked} aria-invalid={(method === "cash" ? cashAmountError : nonCashAllocationError) || undefined} aria-describedby={(method === "cash" ? cashAmountError : nonCashAllocationError) ? errorId : undefined} />
                  </label>
                ))}
                {!plan.error && plan.change > 0 && <div className="new-order-payment-change"><span>Cambio</span><strong><Money value={plan.change} /></strong></div>}
                {showPlanError && <p ref={errorRef} id={errorId} className="new-order-payment-error" role="alert" tabIndex={-1}>{plan.error}</p>}
              </section>
            )}

            {!deferred && usesCash && !cashLoadError && (!tableCheckout || Boolean(activeRegister)) && (
              <div ref={cashContextRef} className="new-order-cash-context">
                {registerSessions.length > 1 && !cashLoading ? (
                  <label className={`new-order-cash-session ${cashSessionError ? "invalid" : ""}`}>
                    Turno de caja
                    <select
                      value={selectedSession?.id || ""}
                      onChange={(event) => {
                        setCashSessionId(Number(event.target.value) || null);
                        setSubmitted(false);
                      }}
                      disabled={locked}
                      aria-invalid={cashSessionError || undefined}
                      aria-describedby={cashSessionError ? errorId : undefined}
                    >
                      <option value="">Selecciona el turno</option>
                      {registerSessions.map((session) => (
                        <option key={session.id} value={session.id}>
                          {registers.find((register) => register.id === session.register_id)?.name || `Caja ${session.register_id}`}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <div className="new-order-cash-status">
                    {cashLoading ? <><LoaderCircle className="spin" /><span>Consultando caja...</span></> : selectedCashSession ? <><Banknote /><span>Se registrará en <strong>{selectedRegister?.name || `Caja ${selectedCashSession.register_id}`}</strong>.</span></> : <><Banknote /><span>{activeRegisterId ? "El cobro abrirá el período de la caja seleccionada." : "La caja predeterminada abrirá su período al confirmar el cobro."}</span></>}
                  </div>
                )}
              </div>
            )}

            {showPlanError && mode !== "cash" && mode !== "multiple" && <p ref={errorRef} id={errorId} className="new-order-payment-error" role="alert" tabIndex={-1}>{plan.error}</p>}
          </div>

          <footer className="new-order-payment-actions">
            <button className="button button-secondary" onClick={onClose} disabled={locked}>Cancelar</button>
            <button className="button button-primary" data-dialog-initial-focus={forceDeferredPayment || undefined} onClick={submit} disabled={busy || (!recovering && !deferred && (!mode || cashLoading || registerError || Boolean(cashLoadError)))}>
              {busy && <LoaderCircle className="spin" />}
              {busy ? "Procesando..." : recovering ? "Reintentar confirmación" : forceDeferredPayment ? "Guardar sin cobrar" : deferred ? "Enviar a cocina" : <>Cobrar <Money value={total} /></>}
            </button>
          </footer>
        </section>
      </div>
    </DialogPortal>
  );
}
