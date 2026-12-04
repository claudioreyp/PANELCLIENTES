import { useEffect, useRef, useState, type FormEvent } from "react";
import { SettingsCard, SettingsFeedback } from "../components/settings/SettingsPrimitives";
import { useDirtyRegistration, useSettingsEnabled } from "../components/settings/SettingsState";
import { UbigeoField } from "../components/settings/UbigeoField";
import { fiscalApi, type FiscalIssuer, type FiscalSettings } from "./api";
import { useIdentityLookup } from "./identityLookup";
import { RegimeHelp, type RegimeChoice } from "./RegimeHelp";

type TaxChoice = { affectation: string; tax_rate: string };
const taxes: Record<string, TaxChoice> = {
  standard: { affectation: "10", tax_rate: "18.00" },
  reduced: { affectation: "10", tax_rate: "10.50" },
};
const taxLabels: Record<string, string> = {
  standard: "Gravado · 18 %", reduced: "Gravado · tasa reducida 2026 (10,5 %)",
};
function taxKey(profile?: TaxChoice) {
  return Object.keys(taxes).find(key => taxes[key].affectation === profile?.affectation
    && Number(taxes[key].tax_rate) === Number(profile.tax_rate));
}
function profileDraft(issuer: FiscalIssuer | null) {
  const product = issuer && { affectation: issuer.default_affectation, tax_rate: issuer.default_tax_rate };
  const delivery = issuer?.tax_profiles?.delivery;
  const sameDelivery = product && delivery && product.affectation === delivery.affectation && Number(product.tax_rate) === Number(delivery.tax_rate);
  return {
    ruc: issuer?.ruc ?? "", legalName: issuer?.legal_name ?? null, address: issuer?.address ?? "", ubigeo: issuer?.ubigeo ?? "",
    establishment: issuer?.establishment_code ?? "0000",
    regime: (issuer?.tax_regime ?? "") as RegimeChoice, source: issuer?.verification_note ?? "",
    product: product ? taxKey(product) ?? "saved" : "standard",
    delivery: sameDelivery || !issuer ? "same" : delivery ? "saved" : "pending",
  };
}

export function FiscalIssuerEditor({ issuer, onCancel, onSaved }: {
  issuer: FiscalIssuer | null; onCancel: () => void; onSaved: () => Promise<void>;
}) {
  const enabled = useSettingsEnabled();
  const [draft, setDraft] = useState(() => profileDraft(issuer));
  const [confirmed, setConfirmed] = useState(false);
  const [reduced, setReduced] = useState(issuer?.reduced_rate_verified ?? false);
  const [lookup, setLookup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => { mutation.current?.abort(); }, [enabled]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(profileDraft(issuer)) || confirmed;
  const identity = useIdentityLookup("issuer", "RUC", draft.ruc, enabled && lookup);
  const legalName = draft.legalName ?? identity.name ?? "";
  const nrus = draft.regime === "NRUS";
  const requiresReduced = !nrus && draft.product === "reduced";
  const allowed = !!draft.regime && confirmed && (!requiresReduced || reduced) && !!legalName.trim() && /^[0-9]{4}$/.test(draft.establishment);
  useDirtyRegistration({ dirty, saving, save: null });

  function field<K extends keyof typeof draft>(key: K, value: typeof draft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
    setConfirmed(false); setError("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!enabled || !allowed || !form.current?.reportValidity() || mutation.current) return;
    const product = nrus ? { affectation: "30", tax_rate: "0.00" } : taxes[draft.product] ?? { affectation: issuer!.default_affectation, tax_rate: issuer!.default_tax_rate };
    const delivery = draft.delivery === "same" ? product : draft.delivery === "saved" ? issuer?.tax_profiles?.delivery : undefined;
    const taxProfiles = { ...issuer?.tax_profiles };
    if (delivery && !nrus) taxProfiles.delivery = delivery;
    else delete taxProfiles.delivery;
    const controller = new AbortController();
    mutation.current = controller; setSaving(true); setError("");
    try {
      await fiscalApi<FiscalSettings>("/settings", { method: "PUT", signal: controller.signal, body: JSON.stringify({
        expected_version: issuer?.version ?? 0, environment: "production", currency: "PEN",
        ruc: draft.ruc, legal_name: legalName.trim(), address: draft.address.trim(), ubigeo: draft.ubigeo,
        establishment_code: draft.establishment,
        tax_regime: draft.regime, verification_confirmed: confirmed, verification_note: draft.source.trim(),
        default_affectation: product.affectation, default_tax_rate: product.tax_rate,
        reduced_rate_verified: nrus ? false : reduced, tax_profiles: nrus ? {} : taxProfiles, series: [],
      }) });
      if (!controller.signal.aborted) await onSaved();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo guardar el perfil fiscal.");
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  const options = Object.entries(taxLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>);
  return <SettingsCard title="Ficha fiscal de la sucursal">
    <form ref={form} onSubmit={save}>
      <fieldset className="local-fiscal-form" disabled={saving || !enabled}>
        <legend className="sr-only">Datos del emisor</legend>
        <div className="local-fiscal-fields">
          <label>RUC del emisor<input required inputMode="numeric" maxLength={11} pattern="[0-9]{11}" value={draft.ruc}
            onChange={e => { setLookup(true); setConfirmed(false); setDraft({ ...draft, ruc: e.target.value, legalName: null }); }} /></label>
          <label>Razón social del emisor<input required maxLength={180} value={legalName} onChange={e => field("legalName", e.target.value)} /></label>
          {identity.message && <p className="local-fiscal-full fiscal-hint" role="status">{identity.message}</p>}
          <label className="local-fiscal-full">Dirección fiscal (opcional)<input maxLength={300} value={draft.address} onChange={e => field("address", e.target.value)} /></label>
          <label>Código de establecimiento SUNAT<input required inputMode="numeric" pattern="[0-9]{4}" maxLength={4}
            value={draft.establishment} onChange={e => field("establishment", e.target.value)} /></label>
          <div className="local-fiscal-full"><UbigeoField required={false} value={draft.ubigeo || null} onChange={value => field("ubigeo", value || "")} disabled={!enabled || saving} /></div>
          <div className="local-fiscal-full"><RegimeHelp value={draft.regime} onChange={value => field("regime", value)} /></div>
          {draft.regime && !nrus && <>
            <label>Impuestos de los productos<select value={draft.product} onChange={e => field("product", e.target.value)}>
              {draft.product === "saved" && <option value="saved">Tratamiento guardado</option>}{options}
            </select></label>
            <label>Impuestos del servicio de entrega<select value={draft.delivery} onChange={e => field("delivery", e.target.value)}>
              <option value="pending">Pendiente de configurar</option><option value="same">Mismo tratamiento que los productos</option>
              {draft.delivery === "saved" && <option value="saved">Tratamiento guardado</option>}
            </select></label>
            {requiresReduced && <label className="local-fiscal-full local-fiscal-check"><input type="checkbox" required checked={reduced}
              onChange={e => { setReduced(e.target.checked); setConfirmed(false); }} />Verifiqué que el emisor cumple los requisitos de la tasa reducida.</label>}
          </>}
          <label className="local-fiscal-full">Fuente de verificación (opcional)<textarea maxLength={2000} rows={2} value={draft.source}
            placeholder="Documento que consultaste" onChange={e => field("source", e.target.value)} /></label>
          <label className="local-fiscal-full local-fiscal-check"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            Confirmo que los datos y el régimen coinciden con la ficha RUC del restaurante.</label>
        </div>
        <SettingsFeedback error={error} />
        <div className="modal-form-actions"><button className="button button-secondary" type="button" onClick={onCancel}>Cancelar</button>
          <button className="button button-primary" type="submit" disabled={!allowed || identity.loading || saving}>{saving ? "Guardando…" : "Guardar ficha fiscal"}</button></div>
      </fieldset>
    </form>
  </SettingsCard>;
}
