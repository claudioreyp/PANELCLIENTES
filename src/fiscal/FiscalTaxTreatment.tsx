import { useEffect, useRef, useState, type FormEvent } from "react";
import { SettingsCard, SettingsFeedback } from "../components/settings/SettingsPrimitives";
import { useDirtyRegistration, useSettingsEnabled } from "../components/settings/SettingsState";
import { fiscalApi, type FiscalIssuer } from "./api";

type Profile = { affectation: string; tax_rate: string };
const treatments: Record<string, string> = { "10": "Gravado", "20": "Exonerado", "30": "Inafecto" };
function rate(value: string) { return Number(value).toLocaleString("es-PE", { maximumFractionDigits: 2 }); }
function label(profile?: Profile) {
  return profile ? treatments[profile.affectation] + (profile.affectation === "10" ? ` · ${rate(profile.tax_rate)} %` : "") : "Pendiente de configurar";
}

export function FiscalTaxTreatment({ issuer, owner, onSaved }: { issuer: FiscalIssuer; owner: boolean; onSaved: () => void }) {
  const enabled = useSettingsEnabled();
  const original = { affectation: issuer.default_affectation, tax_rate: issuer.default_tax_rate };
  const delivery = issuer.tax_profiles?.delivery;
  const initialSame = !!delivery && delivery.affectation === original.affectation && Number(delivery.tax_rate) === Number(original.tax_rate);
  const [edit, setEdit] = useState(false);
  const [products, setProducts] = useState<Profile>(original);
  const [same, setSame] = useState(initialSame);
  const [source, setSource] = useState(issuer.verification_note);
  const [verified, setVerified] = useState(false);
  const [reduced, setReduced] = useState(issuer.reduced_rate_verified);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => { mutation.current?.abort(); }, [enabled]);
  const dirty = edit && (products.affectation !== original.affectation || Number(products.tax_rate) !== Number(original.tax_rate) ||
    same !== initialSame || source !== issuer.verification_note || reduced !== issuer.reduced_rate_verified);
  useDirtyRegistration({ dirty, saving, save: null });
  function cancel() {
    setEdit(false); setProducts(original); setSame(initialSame); setReduced(issuer.reduced_rate_verified);
    setVerified(false); setSource(issuer.verification_note); setError("");
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!enabled || !owner || !dirty || !verified || mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller; setSaving(true); setError("");
    try {
      await fiscalApi("/tax-treatment", { method: "PATCH", signal: controller.signal,
        body: JSON.stringify({ expected_version: issuer.version, products, delivery: same ? products : delivery || null,
          verification_confirmed: verified, reduced_rate_verified: reduced, verification_note: source }) });
      if (!controller.signal.aborted) { setEdit(false); onSaved(); }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo guardar el tratamiento tributario.");
    } finally {
      mutation.current = null; if (!controller.signal.aborted) setSaving(false);
    }
  }
  return <SettingsCard title="Impuestos de productos y envío">
    {!edit ? <>
      <dl className="fiscal-issuer-grid"><div><dt>Productos</dt><dd>{label(original)}</dd></div>
        <div><dt>Servicio de entrega</dt><dd>{label(delivery)}</dd></div></dl>
      {owner && <div className="fiscal-connection-check"><button type="button" className="button button-secondary" disabled={!enabled} onClick={() => setEdit(true)}>Editar tratamiento tributario</button></div>}
    </> : <form onSubmit={save}>
      <fieldset className="local-fiscal-form" disabled={saving || !enabled}>
        <legend className="sr-only">Tratamiento tributario</legend>
        <div className="local-fiscal-fields">
          <label>Tratamiento habitual de los productos<select value={products.affectation} onChange={e => { setVerified(false); setProducts({ affectation: e.target.value, tax_rate: e.target.value === "10" ? "18.00" : "0.00" }); }}>
            {Object.entries(treatments).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          {products.affectation === "10" && <label>Tasa aplicable<select value={Number(products.tax_rate).toFixed(2)} onChange={e => { setVerified(false); setProducts({ ...products, tax_rate: e.target.value }); }}>
            <option value="18.00">18 %</option><option value="10.50">10,5 % · tasa reducida 2026</option></select></label>}
          <label className="local-fiscal-check local-fiscal-full"><input type="checkbox" checked={same} onChange={e => { setVerified(false); setSame(e.target.checked); }} />Aplicar el tratamiento de los productos al envío</label>
          {!same && <p>Tratamiento guardado del envío · {label(delivery)}</p>}
          {Number(products.tax_rate) === 10.5 && <>
            <label className="local-fiscal-check local-fiscal-full"><input type="checkbox" checked={reduced} required onChange={e => setReduced(e.target.checked)} />Verifiqué la elegibilidad del emisor para la tasa reducida de 2026.</label>
            <a href="https://orientacion.sunat.gob.pe/reduccion-del-igv-para-restaurantes-hoteles-y-alojamiento-turisticos-1" target="_blank" rel="noopener noreferrer">Requisitos de SUNAT para la tasa reducida</a>
          </>}
          <label className="local-fiscal-full">Fuente de verificación<textarea required minLength={5} maxLength={2000} value={source} onChange={e => { setVerified(false); setSource(e.target.value); }} /></label>
          <label className="local-fiscal-check local-fiscal-full"><input type="checkbox" checked={verified} required onChange={e => setVerified(e.target.checked)} />Confirmo el tratamiento para los próximos comprobantes.</label>
        </div>
        <SettingsFeedback error={error} />
        <div className="modal-form-actions"><button className="button button-secondary" type="button" onClick={cancel}>Cancelar</button>
          <button className="button button-primary" type="submit" disabled={!dirty || !verified || saving}>{saving ? "Guardando…" : "Guardar impuestos"}</button></div>
      </fieldset>
    </form>}
  </SettingsCard>;
}
