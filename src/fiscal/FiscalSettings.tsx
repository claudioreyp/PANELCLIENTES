import { useEffect, useRef, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { SettingsCard, SettingsFeedback, SettingsSectionHeader } from "../components/settings/SettingsPrimitives";
import { SunatAccessCard } from "../components/settings/SunatAccessCard";
import { useSettingsEnabled, useSettingsQuery } from "../components/settings/SettingsState";
import { environmentLabel, fiscalApi, type FiscalSettings as Settings } from "./api";
import "./fiscal.css";

type Verification = { verified: boolean; environment: string; checked_at: string };
const regimes = { NRUS: "Nuevo RUS", RER: "Régimen Especial de Renta", RMT: "Régimen MYPE Tributario", GENERAL: "Régimen General" };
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

export default function FiscalSettings({ fiscalAccess }: { fiscalAccess: boolean }) {
  if (fiscalAccess) return <PilotSettings />;
  return <section className="settings-section-stack">
    <SettingsSectionHeader title="SUNAT" description="Registro del restaurante como emisor en APISUNAT." />
    <IssuerEnrollment />
  </section>;
}

function PilotSettings() {
  const enabled = useSettingsEnabled();
  const query = useSettingsQuery<Settings | null>("/fiscal/settings", null);
  const request = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState("");
  const [error, setError] = useState("");
  const settings = query.data;
  const issuer = settings?.issuer;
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
    <SettingsSectionHeader title="SUNAT" description="Emisión de boletas y facturas electrónicas de esta sucursal." />
    <SettingsFeedback notice={query.notice} error={query.error || error} />
    {query.loading && <p role="status">Consultando la configuración fiscal…</p>}
    {query.error && <button className="button button-secondary" onClick={() => void query.reload()}>Volver a consultar</button>}
    {settings && <>
      <SettingsCard title="Emisor">
        {issuer ? <dl className="fiscal-issuer-grid">
          <div><dt>Razón social</dt><dd>{issuer.legal_name}</dd></div>
          <div><dt>RUC</dt><dd>{issuer.ruc}</dd></div>
          <div><dt>Régimen tributario</dt><dd>{regimes[issuer.tax_regime] || "Por confirmar"}</dd></div>
          <div><dt>Ambiente</dt><dd>{environmentLabel(issuer.environment)}</dd></div>
        </dl> : <p>El alta del emisor está pendiente.</p>}
      </SettingsCard>
      <SettingsCard title="Conexión con APISUNAT">
        <dl className="fiscal-issuer-grid">
          <div><dt>Credencial de producción</dt><dd>{configured ? "Configurada" : "Pendiente de configurar"}</dd></div>
          <div><dt>Emisión</dt><dd>{settings.production_enabled ? "Habilitada" : "Pausada"}</dd></div>
          <div><dt>Primer comprobante aceptado</dt><dd>{accepted || "Pendiente"}</dd></div>
        </dl>
        <div className="fiscal-connection-check"><button type="button" className="button button-secondary" disabled={!enabled || checking || !configured} onClick={() => void verify()}>
          <RefreshCw aria-hidden="true" />{checking ? "Verificando…" : "Verificar conexión"}
        </button>{checkedAt && <span role="status">Credencial verificada el {checkedAt}</span>}</div>
      </SettingsCard>
    </>}
    <IssuerEnrollment ruc={issuer?.ruc} />
  </section>;
}
