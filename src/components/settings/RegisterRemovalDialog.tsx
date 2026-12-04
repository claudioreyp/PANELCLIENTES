import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { archiveSettingsResource, settingsErrorMessage, settingsIdempotencyKey } from "../../lib/settings";
import { allowedSection } from "../../lib/staff-access";
import type { RestaurantContext } from "../../types";
import type { SettingsRegister } from "../../types/settings";
import { SettingsConfirmDialog } from "./SettingsPrimitives";
import { useDirtyRegistration } from "./SettingsState";

type Register = SettingsRegister & { branch_id?: number };
type Period = {
  register: Pick<Register, "id" | "branch_id" | "is_default">;
  session_id: number | null;
  version: number;
  pending_order_count: number;
  opening_fund: number;
  has_card_activity: boolean;
  has_cash_activity: boolean;
  transfer_expected_amount: number;
};

async function readPeriod(id: number, branchId: number, signal?: AbortSignal) {
  const period = await api<Period>(`/cash/registers/${id}/cut-preview`, { signal });
  if (period.register?.id !== id || period.register.branch_id !== branchId ||
    (period.session_id !== null && !(Number.isSafeInteger(period.session_id) && period.session_id > 0))) {
    throw new Error("No se pudo verificar el período de esta caja.");
  }
  return period;
}

function removalBlock(period: Period) {
  if (period.register.is_default) return "Selecciona otra caja predeterminada antes de eliminarla.";
  if (period.session_id === null) return null;
  if (period.pending_order_count !== 0) return "Revisa las cuentas pendientes de cobro antes de cerrar esta caja.";
  // A new period starts at version 1, including when it inherits a retained opening fund.
  // Payments, refunds and manual movements all advance its version.
  if (period.version !== 1 || period.has_card_activity !== false || period.transfer_expected_amount !== 0 ||
    !Number.isFinite(period.opening_fund) || period.has_cash_activity !== (period.opening_fund > 0)) {
    return "Haz el corte habitual de esta caja para cuadrar sus operaciones. Luego vuelve a eliminarla.";
  }
  return null;
}

export function RegisterRemovalDialog({ register, branchId, onCancel, onRemoved }: {
  register: Register; branchId: number; onCancel: () => void; onRemoved: () => void;
}) {
  const [period, setPeriod] = useState<Period | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);
  const [closedHere, setClosedHere] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [archiveKey] = useState(() => settingsIdempotencyKey("remove-register"));
  const archiveAttempted = useRef(false);
  const closeAttempted = useRef(false);
  const locked = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useDirtyRegistration({ dirty: false, saving, save: null });

  useEffect(() => {
    const controller = new AbortController();
    readPeriod(register.id, branchId, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setPeriod(value); })
      .catch((cause) => { if (!controller.signal.aborted) setError(settingsErrorMessage(cause, "No se pudo consultar la caja.")); });
    return () => controller.abort();
  }, [register.id, branchId, readAttempt]);

  const needsClose = period !== null && period.session_id !== null && !closedHere;
  const counted = Number(amount.replace(",", "."));
  const validAmount = /^\d+(?:[.,]\d{1,2})?$/.test(amount) && counted <= 9_999_999_999.99;
  const block = period && removalBlock(period);
  const canSubmit = period && !block && (!needsClose || validAmount);

  async function confirm() {
    if (!canSubmit || !period || locked.current) return;
    locked.current = true;
    setSaving(true);
    setError(null);
    let closed = closedHere;
    try {
      const [context, registers, current] = await Promise.all([
        api<RestaurantContext>("/context"),
        api<Register[]>(`/cash/registers?branch_id=${branchId}`),
        readPeriod(register.id, branchId),
      ]);
      if (!mounted.current) return;
      if (!allowedSection(context, "cajas") || !context.branches?.some((branch) => branch.id === branchId) ||
        (context.branch_ids && !context.branch_ids.includes(branchId)) ||
        (context.cash_register_ids && !context.cash_register_ids.includes(register.id))) {
        throw new Error("Se necesita permiso para administrar esta caja.");
      }
      const active = registers.filter((row) => row.active && row.branch_id === branchId);
      const target = active.find((row) => row.id === register.id);
      if (closeAttempted.current && current.session_id === null) {
        closed = true;
        setClosedHere(true);
      }
      // Replaying this same deletion key recovers an earlier successful deletion whose response was lost.
      if (target || !archiveAttempted.current) {
        if (!target || target.is_default || target.version !== register.version || active.length < 2) {
          throw new Error("La configuración de las cajas cambió. Cancela y revisa la lista antes de continuar.");
        }
        if (current.session_id !== (closed ? null : period.session_id)) {
          throw new Error("El período de esta caja cambió. Cancela y vuelve a revisar la caja.");
        }
        const reason = removalBlock(current);
        if (reason) { setPeriod(current); throw new Error(reason); }
        if (current.session_id !== null) {
          closeAttempted.current = true;
          const result = await api<{ id: number; status: string }>(`/cash/sessions/${current.session_id}/close`, {
            method: "POST", body: JSON.stringify({ declared_amount: counted }),
          });
          if (!mounted.current) return;
          if (result?.id !== current.session_id || result.status !== "closed") throw new Error("No se pudo confirmar el cierre.");
          closed = true;
          setClosedHere(true);
        }
      }
      archiveAttempted.current = true;
      const result = await archiveSettingsResource(`/cash/registers/${register.id}`, register.version, archiveKey) as Register;
      if (result?.id !== register.id || result.branch_id !== branchId || result.active !== false) {
        throw new Error("No se pudo confirmar la eliminación. Reintenta para consultar el resultado.");
      }
      if (mounted.current) onRemoved();
    } catch (cause) {
      if (!mounted.current) return;
      if (closeAttempted.current && !closed) {
        // A lost response may mean the close committed. Do not close a replacement period on retry.
        try {
          const after = await readPeriod(register.id, branchId);
          if (!mounted.current) return;
          if (after.session_id === null) { closed = true; setClosedHere(true); }
        } catch { /* Keep the original period pinned until its state can be verified. */ }
      }
      if (mounted.current) setError((closed ? "La caja se cerró. Falta eliminarla. " : "") +
        settingsErrorMessage(cause, "No se pudo eliminar la caja."));
    } finally {
      if (mounted.current) { locked.current = false; setSaving(false); }
    }
  }

  return <SettingsConfirmDialog title="Eliminar caja"
    detail={`«${register.name}» dejará de aceptar movimientos. Sus cortes y pagos se conservarán.`}
    confirmLabel={closedHere ? "Reintentar eliminación" : needsClose ? "Cerrar y eliminar" : "Eliminar"}
    cancelLabel="Cancelar" danger busy={saving} confirmDisabled={!canSubmit} error={error}
    onCancel={onCancel} onConfirm={() => void confirm()}>
    {!period && !error && <p role="status">Consultando el período de la caja…</p>}
    {!period && error && <button className="button button-secondary" type="button" onClick={() => {
      setError(null); setReadAttempt((value) => value + 1);
    }}>Reintentar consulta</button>}
    {block && block !== error && <p role="status">{block}</p>}
    {needsClose && !block && <>
      <label className="settings-field">Efectivo contado
        <input inputMode="decimal" autoComplete="off" aria-describedby="register-removal-cash-help" value={amount} disabled={saving} onChange={(event) => setAmount(event.target.value)} />
      </label>
      <p id="register-removal-cash-help" className="form-help">Confirma cuando hayan terminado los cobros en esta caja. Si no hay efectivo, escribe 0.</p>
    </>}
  </SettingsConfirmDialog>;
}
