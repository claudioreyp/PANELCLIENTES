import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { SettingsCard, SettingsFeedback, SettingsSectionHeader } from "../components/settings/SettingsPrimitives";
import { useDirtyRegistration, useSettingsEnabled } from "../components/settings/SettingsState";
import { fiscalApi, type BusinessFiscalConnection } from "./api";
import { DevelopmentSample } from "./DevelopmentSample";

export type LinkScope = { businessId: number; branchId: number; branchName: string };
type Environment = "development" | "production";
type LinkState = {
  business_id: number; branch_id: number; environment: Environment; profile_ready: boolean;
  ruc: string | null; legal_name: string | null; tax_regime: string | null; configured: boolean;
  boleta_series: string | null; factura_series: string | null;
  business_connections?: BusinessFiscalConnection[]; shared_issuer_id?: number | null;
  establishment_code?: string | null; version?: number;
};
const labels = { development: "Desarrollo", production: "Producción" };
function matchesScope(state: LinkState, scope: Pick<LinkScope, "businessId" | "branchId">, environment: Environment) {
  return state.environment === environment && state.business_id === scope.businessId && state.branch_id === scope.branchId;
}

export function OwnerFiscalLink({ scope, onBack }: { scope: LinkScope; onBack: () => void }) {
  const enabled = useSettingsEnabled();
  const [environment, setEnvironment] = useState<Environment>("production");
  const [saving, setSaving] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  useDirtyRegistration({ dirty: false, saving, save: null });
  return <section className="settings-section-stack">
    <SettingsSectionHeader title="Vinculación con APISUNAT" description={scope.branchName}
      action={<button type="button" ref={back} className="button button-secondary" disabled={saving} onClick={onBack}><ArrowLeft size={16} aria-hidden="true" />Volver a SUNAT</button>} />
    <SettingsCard title="Ambiente de la credencial">
      <label>Ambiente<select value={environment} disabled={saving || !enabled} onChange={e => setEnvironment(e.target.value as Environment)}>
        <option value="production">Producción</option><option value="development">Desarrollo</option>
      </select></label>
      <p className="fiscal-hint">{environment === "production" ? "La caja usa este vínculo para emitir comprobantes reales." : "Usa las credenciales de Desarrollo para revisar una muestra sin validez tributaria."}</p>
    </SettingsCard>
    <LinkForm key={`${scope.businessId}:${scope.branchId}:${environment}`} scope={scope} environment={environment} saving={saving} setSaving={setSaving} />
  </section>;
}

function LinkForm({ scope, environment, saving, setSaving }: {
  scope: LinkScope; environment: Environment; saving: boolean; setSaving: (value: boolean) => void;
}) {
  const enabled = useSettingsEnabled();
  const [link, setLink] = useState<LinkState | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ruc, setRuc] = useState("");
  const [boleta, setBoleta] = useState("");
  const [factura, setFactura] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [sourceId, setSourceId] = useState("");
  const [establishment, setEstablishment] = useState("");
  const mutation = useRef<AbortController | null>(null);
  const { businessId, branchId } = scope;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fiscalApi<LinkState>(`/link?environment=${environment}`, { signal: controller.signal, cache: "no-store" })
      .then(state => {
        if (!matchesScope(state, { businessId, branchId }, environment)) throw new Error("La conexión no corresponde a la sucursal actual.");
        if (!controller.signal.aborted) {
          setLink(state); setBoleta(state.boleta_series || ""); setFactura(state.factura_series || "");
          setSourceId(state.shared_issuer_id ? String(state.shared_issuer_id)
            : state.business_connections?.length === 1 ? String(state.business_connections[0].issuer_id) : "");
          setEstablishment(state.shared_issuer_id ? state.establishment_code || "" : "");
        }
      }).catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo consultar la vinculación.");
      });
    return () => { controller.abort(); mutation.current?.abort(); };
  }, [businessId, branchId, environment, enabled, revision]);

  const sources = link?.business_connections || [];
  const source = sources.find(item => String(item.issuer_id) === sourceId);
  const nrus = (source?.tax_regime || link?.tax_regime) === "NRUS";
  const identityReady = source ? /^[0-9]{4}$/.test(establishment) : link?.profile_ready && !!link.ruc && ruc === link.ruc;
  const canSave = identityReady && confirmed && /^B[A-Z0-9]{3}$/.test(boleta)
    && (nrus || !factura || /^F[A-Z0-9]{3}$/.test(factura));
  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!enabled || !canSave || mutation.current || !form.reportValidity()) return;
    if (sessionStorage.getItem("impulsa.businessId") !== String(businessId) || sessionStorage.getItem("impulsa.branchId") !== String(branchId)) {
      setError("Cambió la sucursal activa. Vuelve a abrir su configuración."); return;
    }
    const data = new FormData(form);
    const body = JSON.stringify(source ? {
      source_issuer_id: source.issuer_id, source_version: source.version, expected_version: link?.version ?? 0,
      confirmed_ruc: source.ruc, establishment_code: establishment, identity_confirmed: true, boleta_series: boleta,
      ...(!nrus && factura ? { factura_series: factura } : {}),
    } : {
      environment, confirmed_ruc: ruc, persona_id: String(data.get("persona_id")).trim(),
      persona_token: String(data.get("persona_token")).trim(), boleta_series: boleta,
      ...(!nrus && factura ? { factura_series: factura } : {}), identity_confirmed: true,
    });
    const controller = new AbortController();
    mutation.current = controller;
    const secret = form.elements.namedItem("persona_token") as HTMLInputElement | null;
    if (secret) secret.value = "";
    setSaving(true); setError(""); setNotice("");
    try {
      const result = await fiscalApi<LinkState>(source ? "/link/shared" : "/link", { method: "PUT", body, signal: controller.signal, redirect: "error", cache: "no-store" });
      if (controller.signal.aborted) return;
      if (!result.configured || !matchesScope(result, scope, environment) || result.ruc !== (source?.ruc || ruc)
          || (source && result.shared_issuer_id !== source.issuer_id)) throw new Error("No se pudo confirmar el vínculo de esta sucursal.");
      setLink(result); setBoleta(result.boleta_series || ""); setFactura(result.factura_series || "");
      form.reset(); setRuc(""); setConfirmed(false); setNotice(`Conexión verificada y guardada en ${labels[environment].toLowerCase()}.`);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo guardar la conexión.");
    } finally { mutation.current = null; setSaving(false); }
  }
  const mismatch = ruc.length === 11 && ruc !== link?.ruc;
  return <>
    <SettingsFeedback error={error} success={notice} />
    {!link && (error ? <button className="button button-secondary" onClick={() => { setError(""); setRevision(n => n + 1); }}>Volver a consultar</button> : <p role="status">Consultando la conexión…</p>)}
    {link && <>
      <SettingsCard title={`Emisor de ${labels[environment].toLowerCase()}`}>
        <dl className="fiscal-issuer-grid">
          <div><dt>Razón social</dt><dd>{source?.legal_name || link.legal_name || "Pendiente"}</dd></div>
          <div><dt>RUC</dt><dd>{source?.ruc || link.ruc || "Pendiente"}</dd></div>
          <div><dt>Credencial</dt><dd>{link.configured ? "Configurada" : "Pendiente"}</dd></div>
        </dl>
      </SettingsCard>
      {sources.length > 0 && <label>Conexión del negocio<select value={sourceId} disabled={saving || !!link.shared_issuer_id} onChange={e => {
        setSourceId(e.target.value); setConfirmed(false); setEstablishment(""); setBoleta(""); setFactura("");
      }}>
        <option value="">Selecciona una conexión</option>
        {sources.map(item => <option key={item.issuer_id} value={item.issuer_id}>{item.legal_name} · {item.ruc} · {item.branch_name}</option>)}
      </select></label>}
      {link.shared_issuer_id && !source ? <p role="status">Para editar este vínculo se necesita acceso a la sucursal que administra la conexión del negocio.</p>
        : !link.profile_ready && !source ? <p role="status">{sources.length ? "Selecciona el emisor que corresponde a esta sucursal." : "Guarda la ficha fiscal de la sucursal en Configuración → SUNAT antes de vincularla."}</p> :
        <form autoComplete="off" onSubmit={verify}>
          <fieldset className="local-fiscal-form" disabled={saving || !enabled}>
            <legend className="sr-only">Credenciales y series de {labels[environment]}</legend>
            {source ? <SettingsCard title="Establecimiento de la sucursal">
              <label>Código de establecimiento SUNAT<input required inputMode="numeric" maxLength={4} pattern="[0-9]{4}" value={establishment}
                onChange={e => { setEstablishment(e.target.value); setConfirmed(false); }} /></label>
              <p>Consulta el código de cuatro dígitos en la ficha RUC. Para el domicilio fiscal corresponde 0000.</p>
            </SettingsCard> : <SettingsCard title="Credenciales de APISUNAT" description={`Copia los datos de la ficha de esta empresa en ${labels[environment]}.`}>
              <div className="local-fiscal-fields">
                <label>personaId<input name="persona_id" required maxLength={100} spellCheck={false} autoComplete="off" /></label>
                <label>personaToken<input name="persona_token" required type="password" maxLength={2048} spellCheck={false} autoComplete="off" /></label>
                <label>RUC de la ficha de APISUNAT<input value={ruc} onChange={e => setRuc(e.target.value)} required maxLength={11} inputMode="numeric" pattern="[0-9]{11}" aria-invalid={mismatch || undefined} /></label>
              </div>
              {mismatch && <p className="local-fiscal-error">El RUC debe coincidir con el del emisor.</p>}
            </SettingsCard>}
            <SettingsCard title="Series de la sucursal" description="Usa series habilitadas en APISUNAT y exclusivas de esta sucursal.">
              <div className="local-fiscal-fields">
                <label>Serie de boleta<input required maxLength={4} pattern="B[A-Z0-9]{3}" value={boleta} onChange={e => setBoleta(e.target.value.toUpperCase())} placeholder="B001" /></label>
                {!nrus && <label>Serie de factura (opcional)<input maxLength={4} pattern="F[A-Z0-9]{3}" value={factura} onChange={e => setFactura(e.target.value.toUpperCase())} placeholder="F001" /></label>}
              <label className="local-fiscal-check local-fiscal-full"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{source
                ? "Confirmo el establecimiento registrado en SUNAT y las series habilitadas en APISUNAT para esta sucursal."
                : "He cotejado el RUC y el personaId en APISUNAT y confirmado que las series son exclusivas de esta sucursal."}</label>
              </div>
            </SettingsCard>
            <div className="fiscal-link-submit"><button className="button button-primary" type="submit" disabled={saving || !canSave}>
              <ShieldCheck size={18} aria-hidden="true" />{saving ? "Verificando…" : "Verificar y guardar"}
            </button></div>
          </fieldset>
        </form>}
      {environment === "development" && link.configured && link.ruc && <DevelopmentSample invoice={!nrus && !!link.factura_series} nrus={nrus} ruc={link.ruc} />}
    </>}
  </>;
}
