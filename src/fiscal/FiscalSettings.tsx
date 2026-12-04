import { useEffect, useRef, useState } from "react";
import { ExternalLink, Link2, RefreshCw } from "lucide-react";
import { useLocation, useSearchParams } from "react-router-dom";
import { SettingsCard, SettingsFeedback, SettingsSectionHeader } from "../components/settings/SettingsPrimitives";
import { SunatAccessCard } from "../components/settings/SunatAccessCard";
import { useSettingsEnabled, useSettingsQuery } from "../components/settings/SettingsState";
import { environmentLabel, fiscalApi, fiscalRegimeLabel, type FiscalSettings as Settings } from "./api";
import { OwnerFiscalLink, type LinkScope } from "./OwnerFiscalLink";
import { FiscalTaxTreatment } from "./FiscalTaxTreatment";
import { FiscalIssuerEditor } from "./FiscalIssuerEditor";
import { PilotCertificateCheck } from "./PilotCertificateCheck";
import { useIdentityLookup } from "./identityLookup";
import "./fiscal.css";

type Verification = { verified: boolean; environment: string; checked_at: string };
const dateFormat = new Intl.DateTimeFormat("es-PE", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Lima" });
function dateText(iso?: string | null) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return null;
  return dateFormat.format(new Date(iso));
}

function IssuerEnrollment({ ruc }: { ruc?: string | null }) {
  return <>
    <SunatAccessCard ruc={ruc} />
    <SettingsCard title="Certificado digital">
      <div className="fiscal-certificate">
        <p>En la ficha de esa empresa, abre <strong>Actualizar CDT</strong> para cargar el certificado y su contraseña. APISUNAT también solicita las credenciales GRE y verifica el alta antes de habilitar la emisión.</p>
        <a className="button button-secondary" href="https://docs.apisunat.com/otras-guias/pase-a-produccion" target="_blank" rel="noopener noreferrer">Ver requisitos de producción <ExternalLink size={16} aria-hidden="true" /><span className="sr-only"> (se abre en otra pestaña)</span></a>
      </div>
    </SettingsCard>
  </>;
}

export default function FiscalSettings({ fiscalAccess, ownerScope }: { fiscalAccess: boolean; ownerScope?: LinkScope }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  function showLink(open: boolean) {
    const next = new URLSearchParams(params);
    if (open) next.set("vincular", "apisunat");
    else next.delete("vincular");
    setParams(next, { replace: true, state: location.state });
  }
  if (ownerScope && params.get("vincular") === "apisunat") return <OwnerFiscalLink scope={ownerScope} onBack={() => showLink(false)} />;
  if (fiscalAccess || ownerScope) return <BranchFiscalSettings onLink={ownerScope ? () => showLink(true) : undefined} />;
  return <section className="settings-section-stack">
    <SettingsSectionHeader title="SUNAT" description="Registro del restaurante como emisor en APISUNAT." />
    <IssuerEnrollment />
  </section>;
}

function BranchFiscalSettings({ onLink }: { onLink?: () => void }) {
  const enabled = useSettingsEnabled();
  const query = useSettingsQuery<Settings | null>("/fiscal/settings", null);
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [checkedAt, setCheckedAt] = useState("");
  const [error, setError] = useState("");
  const [taxNotice, setTaxNotice] = useState("");
  const [consultRuc, setConsultRuc] = useState(false);
  const settings = query.data;
  const issuer = settings?.issuer;
  const identity = useIdentityLookup("issuer", "RUC", issuer?.ruc || "", enabled && !!onLink && consultRuc);
  const configured = settings?.credential_status?.configured === true && settings.credential_status.environment === "production";
  const accepted = dateText(settings?.first_production_accepted_at);

  useEffect(() => () => { request.current?.abort(); request.current = null; }, [enabled]);
  async function verify() {
    if (!enabled || !configured || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setError("");
    setCheckedAt("");
    try {
      const result = await fiscalApi<Verification>("/verify-connection", { method: "POST", signal: controller.signal });
      const verifiedAt = dateText(result.checked_at);
      if (!result.verified || result.environment !== "production" || !verifiedAt) {
        throw new Error("APISUNAT no confirmó la credencial de producción.");
      }
      if (!controller.signal.aborted) setCheckedAt(verifiedAt);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo verificar la conexión. Vuelve a intentarlo.");
    } finally {
      if (request.current === controller) { request.current = null; setChecking(false); }
    }
  }
  return <section className="settings-section-stack">
    <SettingsSectionHeader title="SUNAT" description="Emisión de boletas y facturas electrónicas de esta sucursal."
      action={onLink && !editing && <button type="button" className="button button-secondary" onClick={onLink} disabled={!enabled || checking}>
        <Link2 size={18} aria-hidden="true" />{!issuer && settings?.business_connections?.length ? "Usar conexión del negocio" : "Vincular con APISUNAT"}</button>} />
    <SettingsFeedback notice={query.notice} error={query.error || error} success={taxNotice} />
    {query.loading && <p role="status">Consultando la configuración fiscal…</p>}
    {query.error && <button className="button button-secondary" onClick={() => void query.reload()}>Volver a consultar</button>}
    {settings && editing && onLink && <FiscalIssuerEditor issuer={issuer || null} onCancel={() => setEditing(false)} onSaved={async () => {
      await query.reload(); setEditing(false); setTaxNotice("Ficha fiscal guardada.");
    }} />}
    {settings && !editing && <>
      <SettingsCard title="Emisor">
        {issuer ? <dl className="fiscal-issuer-grid">
          <div><dt>Razón social</dt><dd>{issuer.legal_name}</dd></div>
          <div><dt>RUC</dt><dd>{issuer.ruc}</dd></div>
          <div><dt>Régimen tributario</dt><dd>{fiscalRegimeLabel(issuer.tax_regime)}</dd></div>
          <div><dt>Ambiente</dt><dd>{environmentLabel(issuer.environment)}</dd></div>
          {issuer.address && <div><dt>Dirección fiscal</dt><dd>{issuer.address}</dd></div>}
          {issuer.ubigeo && <div><dt>Ubigeo</dt><dd>{issuer.ubigeo}</dd></div>}
          {issuer.establishment_code && <div><dt>Código de establecimiento</dt><dd>{issuer.establishment_code}</dd></div>}
        </dl> : onLink && !!settings.business_connections?.length ? <>
          {settings.business_connections.map(item => <p key={item.issuer_id}>{item.legal_name} · RUC {item.ruc} · {item.branch_name}</p>)}
          <p>La conexión del negocio está disponible. Confirma el establecimiento y las series de esta sucursal para habilitar la emisión.</p>
        </> : <p>Registra el RUC, la razón social y el régimen tributario para vincular esta sucursal.</p>}
        {onLink && <button type="button" className="button button-secondary" disabled={!enabled} onClick={() => {
          setEditing(true); setTaxNotice(""); setError("");
        }}>{issuer ? "Editar ficha fiscal" : "Registrar ficha fiscal"}</button>}
        {issuer && onLink && <div className="fiscal-connection-check">
          <button className="button button-secondary" type="button" disabled={identity.loading || !enabled}
            onClick={() => setConsultRuc(value => !value)}>{consultRuc ? "Cerrar consulta de RUC" : "Consultar RUC del emisor"}</button>
          {consultRuc && <span role="status">{identity.name && <strong>{identity.name} · </strong>}{identity.message}</span>}
        </div>}
      </SettingsCard>
      <SettingsCard title="Conexión con APISUNAT">
        {settings.business_regime_changed && <p>El régimen tributario del negocio cambió. Confirma nuevamente la vinculación de esta sucursal para emitir.</p>}
        <dl className="fiscal-issuer-grid">
          <div><dt>Credencial de producción</dt><dd>{configured ? "Configurada" : "Pendiente de configurar"}</dd></div>
          <div><dt>Emisión</dt><dd>{settings.production_enabled ? "Habilitada" : "Pausada"}</dd></div>
          <div><dt>Primer comprobante aceptado</dt><dd>{accepted || "Pendiente"}</dd></div>
          {issuer?.series.filter(series => series.enabled && ["01", "03"].includes(series.document_type)).map(series =>
            <div key={series.series}><dt>{series.document_type === "01" ? "Serie de factura" : "Serie de boleta"}</dt>
              <dd>{series.series} · Último número {series.last_number}</dd></div>)}
        </dl>
        <div className="fiscal-connection-check"><button type="button" className="button button-secondary" disabled={!enabled || checking || !configured} onClick={() => void verify()}>
          <RefreshCw aria-hidden="true" />{checking ? "Verificando…" : "Verificar conexión"}
        </button>{checkedAt && <span role="status">Credencial verificada el {checkedAt}</span>}</div>
      </SettingsCard>
      {issuer && issuer.tax_regime !== "NRUS" && <FiscalTaxTreatment key={issuer.version} issuer={issuer} owner={false}
        onSaved={() => { setTaxNotice("Tratamiento tributario guardado."); void query.reload(); }} />}
    </>}
    {!editing && issuer?.ruc && onLink && <PilotCertificateCheck ruc={issuer.ruc} />}
    {!editing && <IssuerEnrollment ruc={issuer?.ruc} />}
  </section>;
}
