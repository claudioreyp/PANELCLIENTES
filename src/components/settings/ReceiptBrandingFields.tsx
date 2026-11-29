import { ImageIcon, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import { preparePrintLogo } from "../../lib/receipt-branding";
import type { ReceiptBranding } from "../../types/settings";

export function ReceiptBrandingFields({ branding, logo, onChange, loading, setLoading, status, activate }: {
  branding: ReceiptBranding; logo: string | null; onChange: (patch: Partial<ReceiptBranding>) => void;
  loading: boolean; setLoading: (value: boolean) => void;
  status?: "ready" | "available" | "unavailable" | "missing"; activate: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  async function upload(file?: File) {
    if (!file) return;
    setError(""); setLoading(true);
    try {
      const custom_logo = await preparePrintLogo(file);
      onChange({ logo_source: "custom", custom_logo });
    } catch (cause) {
      setError(cause instanceof Error && cause.name !== "EncodingError" ? cause.message : "No se pudo leer la imagen.");
    } finally {
      setLoading(false);
    }
  }
  return <section className="receipt-brand-fields" aria-label="Formato común">
    <h3>Encabezado y pie</h3>
    <label>Logo del restaurante<select disabled={loading} value={branding.logo_source} onChange={event => {
      setError(""); onChange({ logo_source: event.target.value as ReceiptBranding["logo_source"] });
    }}><option value="branch">Logo de la sucursal</option><option value="custom">Logo para impresión</option><option value="none">Sin logo</option></select></label>
    {branding.logo_source !== "none" && <div className="receipt-brand-media">
      <div className="receipt-logo-swatch">{logo ? <img src={logo} alt="Logo seleccionado" /> : <ImageIcon aria-hidden="true" />}</div>
      <div>
        <button className="button button-secondary" type="button" disabled={loading} onClick={() => picker.current?.click()}><Upload />{loading ? "Preparando…" : "Subir imagen"}</button>
        {branding.logo_source === "custom" && branding.custom_logo && <button className="icon-button" aria-label="Quitar logo para impresión" type="button" disabled={loading} onClick={() => onChange({ logo_source: "none", custom_logo: null })}><X /></button>}
        {branding.logo_source === "branch" && status === "available" && <button type="button" className="button button-secondary" onClick={activate}>Aplicar logo de sucursal</button>}
        <small>{!logo && branding.logo_source === "branch" ? (status === "unavailable" ? "No se pudo cargar el logo guardado. " : "Esta sucursal aún no tiene logo. ") : ""}PNG, JPG o WebP · Hasta 200 KB</small>
      </div>
    </div>}
    <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={picker} onChange={event => {
      const file = event.target.files?.[0]; event.target.value = ""; void upload(file);
    }} />
    {error && <p role="alert">{error}</p>}
    <label>Pie general<textarea rows={2} maxLength={500} value={branding.footer} placeholder="¡Gracias por su visita!" onChange={event => onChange({ footer: event.target.value })} /><small>Se usa cuando el comprobante tiene su pie vacío.</small></label>
  </section>;
}
