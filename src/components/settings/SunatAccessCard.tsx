import { ExternalLink } from "lucide-react";
import { SettingsCard } from "./SettingsPrimitives";
import "./sunat-access.css";

export function SunatAccessCard({ ruc }: { ruc?: string | null }) {
  return <SettingsCard title="Tu acceso a SUNAT" className="sunat-access">
    <p>En APISUNAT, selecciona {ruc ? <>la empresa con RUC <strong>{ruc}</strong></> : "la empresa con el RUC de tu restaurante"}. En <strong>Configuración SUNAT</strong>, abre <strong>Usuario Secundario</strong>.</p>
    <dl>
      <div><dt>Usuario SOL</dt><dd>En SOL, abre <strong>Asignar programas</strong> para el usuario secundario del negocio. Marca las dos opciones llamadas «Servicio de Envío de Documentos Electrónicos por Servicio Web» y guarda los cambios.</dd></div>
      <div><dt>Clave SOL</dt><dd>Escribe la clave de ese usuario directamente en APISUNAT, respetando las mayúsculas y minúsculas.</dd></div>
    </dl>
    <div className="sunat-access-links">
      <a className="button button-secondary" href="https://apisunat.com/" target="_blank" rel="noopener noreferrer">
        Registrar acceso SOL en APISUNAT <ExternalLink aria-hidden="true" size={16} /><span className="sr-only"> (se abre en otra pestaña)</span>
      </a>
      <a href="https://docs.apisunat.com/otras-guias/pase-a-produccion/usuario-secundario-sunat" target="_blank" rel="noopener noreferrer">Cómo crear el usuario secundario<span className="sr-only"> (se abre en otra pestaña)</span></a>
    </div>
  </SettingsCard>;
}
