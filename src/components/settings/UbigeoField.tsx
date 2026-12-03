import { useId, useState } from "react";
import catalog from "../../data/ubigeo-inei.json";

export function UbigeoField({ value, onChange, disabled, required = true }: {
  value: string | null; onChange: (code: string | null) => void; disabled: boolean; required?: boolean;
}) {
  const id = useId();
  const match = catalog.find((entry) => entry.code === value);
  const [manual, setManual] = useState(Boolean(value && !match));
  const [selection, setSelection] = useState({ department: "", province: "", value });
  const current = selection.value === value ? selection : { department: "", province: "", value };
  const department = match?.code.slice(0, 2) ?? current.department;
  const province = match?.code.slice(0, 4) ?? current.province;
  const departments = [...new Map(catalog.map((entry) => [entry.code.slice(0, 2), entry.department])).entries()];
  const provinces = [...new Map(catalog.filter((entry) => entry.code.startsWith(department)).map((entry) => [entry.code.slice(0, 4), entry.province])).entries()];
  const districts = catalog.filter((entry) => entry.code.startsWith(province));
  return <fieldset className="sunat-ubigeo" disabled={disabled}>
    <legend>Ubigeo del negocio{!required && " (opcional)"}</legend>
    {manual ? <label htmlFor={`${id}-code`}>Código de ubigeo
      <input id={`${id}-code`} required={required} pattern="[0-9]{6}" value={value ?? ""} inputMode="numeric" maxLength={6} placeholder="6 dígitos" aria-describedby={`${id}-help`} onChange={(event) => onChange(event.target.value || null)} />
    </label> : <div className="sunat-ubigeo-selects">
      <label htmlFor={`${id}-department`}>Departamento
        <select id={`${id}-department`} required={required} value={department} onChange={(event) => { onChange(null); setSelection({ department: event.target.value, province: "", value: null }); }}>
          <option value="">Seleccionar departamento</option>{departments.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-province`}>Provincia
        <select id={`${id}-province`} required disabled={!department} value={province} onChange={(event) => { onChange(null); setSelection({ department, province: event.target.value, value: null }); }}>
          <option value="">Seleccionar provincia</option>{provinces.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-district`}>Distrito
        <select id={`${id}-district`} required disabled={!province} value={match?.code ?? ""} onChange={(event) => { const code = event.target.value || null; onChange(code); setSelection({ department, province, value: code }); }}>
          <option value="">Seleccionar distrito</option>{districts.map((entry) => <option key={entry.code} value={entry.code}>{entry.district}</option>)}
        </select>
      </label>
    </div>}
    <button type="button" className="sunat-text-button" onClick={() => setManual(!manual)}>{manual ? "Seleccionar departamento, provincia y distrito" : "Escribir el código a mano"}</button>
    <small id={`${id}-help`}>{value && /^[0-9]{6}$/.test(value)
      ? match ? `Ubigeo ${value}: ${match.department} / ${match.province} / ${match.district}.` : "Este código no figura en el catálogo local. Se guardará sin asignarle una ubicación."
      : "Selecciona tu distrito o introduce el código de seis dígitos."}</small>
  </fieldset>;
}
