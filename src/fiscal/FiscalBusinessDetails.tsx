import { SettingsCard } from "../components/settings/SettingsPrimitives";
import { useSettingsQuery } from "../components/settings/SettingsState";
import { fiscalRegimeLabel, type FiscalSettings } from "./api";
import "./fiscal.css";

export default function FiscalBusinessDetails({ onOpen }: { onOpen: () => void }) {
  const query = useSettingsQuery<FiscalSettings | null>("/fiscal/settings", null);
  const issuer = query.data?.issuer;
  return <SettingsCard title="Datos fiscales del negocio">
    {query.error ? <p role="alert">{query.error}</p>
      : issuer ? <dl className="local-fiscal-summary">
        <div><dt>Razón social</dt><dd>{issuer.legal_name}</dd></div>
        <div><dt>RUC</dt><dd>{issuer.ruc}</dd></div>
        {issuer.address && <div><dt>Dirección fiscal</dt><dd>{issuer.address}</dd></div>}
        <div><dt>Régimen tributario</dt><dd>{fiscalRegimeLabel(issuer.tax_regime)}</dd></div>
      </dl> : <p role="status">{query.loading ? "Consultando el emisor…" : "Emisor pendiente de configurar."}</p>}
    <footer className="settings-form-actions"><button type="button" className="button button-secondary" onClick={onOpen}>Configurar en SUNAT</button></footer>
  </SettingsCard>;
}
