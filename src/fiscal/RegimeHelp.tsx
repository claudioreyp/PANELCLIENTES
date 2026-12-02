import { Info } from "lucide-react";
import { useId, useState } from "react";
import type { FiscalIssuer } from "./api";
import "../components/settings/sunat-settings.css";

// The empty option is an unconfirmed draft. Only verified regimes are persisted.
export type RegimeChoice = FiscalIssuer["tax_regime"] | "";

export const regimes = {
  "": {
    label: "Sin definir",
    hint: "Consulta tu ficha RUC antes de habilitar la emisión.",
    detail: "Elige el régimen que figura en tu ficha. Puedes seguir tomando pedidos mientras confirmas este dato.",
  },
  NRUS: {
    label: "Nuevo RUS",
    hint: "Solo boletas, sin desglosar IGV. Pagas una cuota mensual según tu categoría.",
    detail: "En las categorías 1 y 2 pagas una cuota mensual de S/ 20 o S/ 50 según tus ingresos o compras. La boleta no otorga crédito fiscal y este régimen no permite emitir facturas.",
  },
  RER: {
    label: "Régimen Especial de Renta (RER)",
    hint: "Hasta S/ 525 000 al año en ingresos netos y en compras. Permite boletas y facturas.",
    detail: "La renta mensual es el 1,5 % de tus ingresos netos. El IGV de la venta se determina según la operación.",
  },
  RMT: {
    label: "Régimen MYPE Tributario",
    hint: "Hasta 1 700 UIT de ingresos netos al año. Permite boletas y facturas.",
    detail: "Hasta 300 UIT de ingresos netos anuales, el pago a cuenta de renta es el 1 % de los ingresos netos del mes. Al superar ese tramo cambia el cálculo. El IGV se determina según la operación.",
  },
  GENERAL: {
    label: "Régimen General",
    hint: "Sin límite de ingresos. Permite boletas y facturas.",
    detail: "Los libros contables exigidos dependen de los ingresos del negocio. El IGV se determina según la operación.",
  },
} as const;

export function RegimeHelp({ value, onChange }: { value: RegimeChoice; onChange?: (value: RegimeChoice) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const current = regimes[value];
  return <div className="fiscal-regime-field">
    <div className="fiscal-regime-label">
      {onChange ? <label htmlFor={id}>Régimen tributario</label> : <span>Régimen tributario</span>}
      <button type="button" className="fiscal-regime-info" aria-label="Ayuda sobre el régimen tributario"
        aria-expanded={open} aria-controls={`${id}-help`} onClick={() => setOpen(!open)}><Info size={17} aria-hidden="true" /></button>
    </div>
    {onChange ? <select id={id} required value={value} aria-describedby={`${id}-hint`} onChange={e => onChange(e.target.value as RegimeChoice)}>
      {Object.entries(regimes).map(([key, regime]) => <option key={key} value={key}>{regime.label}</option>)}
    </select> : <strong>{current.label}</strong>}
    <p id={`${id}-hint`} className="fiscal-hint" aria-live="polite">{current.hint}</p>
    <div hidden={!open} id={`${id}-help`} className="fiscal-regime-explanation">
      <p>{current.detail}</p>
      <a href="https://emprender.sunat.gob.pe/ruc/regimenes-tributarios-mype/regimenes-tributarios" target="_blank" rel="noopener noreferrer">Guía de regímenes de SUNAT</a>
    </div>
  </div>;
}
