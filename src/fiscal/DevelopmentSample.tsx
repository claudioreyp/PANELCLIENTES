import { useEffect, useRef, useState } from "react";
import { SettingsCard } from "../components/settings/SettingsPrimitives";
import { fiscalApi, fiscalMoney, fiscalTypeLabel } from "./api";

type Sample = {
  environment: "development"; label: string; document_type: "01" | "03"; series: string;
  issuer: { ruc: string; legal_name: string }; customer: { name: string };
  items: { description: string; quantity: string; total: string }[];
  taxable_base: string; tax_amount: string; total: string; currency: string;
};
export function DevelopmentSample({ invoice, nrus, ruc }: { invoice: boolean; nrus: boolean; ruc: string }) {
  const [sample, setSample] = useState<Sample | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  async function show(type: "01" | "03") {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller; setBusy(true); setSample(null); setError("");
    try {
      const result = await fiscalApi<Sample>(`/development-sample?document_type=${type}`, { signal: controller.signal, cache: "no-store" });
      if (result.environment !== "development" || result.document_type !== type || result.issuer.ruc !== ruc) throw new Error("La muestra no corresponde a este emisor.");
      if (!controller.signal.aborted) setSample(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo preparar la muestra.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <SettingsCard title="Muestra de Desarrollo">
    <p>Revisa un comprobante con datos de prueba. La muestra no registra una venta ni consume un correlativo.</p>
    <div className="modal-form-actions">
      <button type="button" className="button button-secondary" disabled={busy} onClick={() => void show("03")}>Ver boleta de muestra</button>
      {invoice && <button type="button" className="button button-secondary" disabled={busy} onClick={() => void show("01")}>Ver factura de muestra</button>}
    </div>
    {busy && <p role="status">Preparando muestra…</p>}
    {error && <p className="local-fiscal-error" role="alert">{error}</p>}
    {sample && <section className="local-fiscal-server-preview" aria-label="Vista previa de Desarrollo">
      <h3>{fiscalTypeLabel(sample.document_type)} · {sample.series}</h3><strong>{sample.label}</strong>
      <p>{sample.issuer.legal_name} · RUC {sample.issuer.ruc}</p><p>{sample.customer.name}</p>
      <ul className="local-fiscal-item-list">{sample.items.map((item, i) => <li key={i}><span>{item.quantity} × {item.description}</span><strong>{fiscalMoney(item.total)}</strong></li>)}</ul>
      <dl className="local-fiscal-summary">{!nrus && <><div><dt>Base imponible</dt><dd>{fiscalMoney(sample.taxable_base)}</dd></div>
        <div><dt>IGV</dt><dd>{fiscalMoney(sample.tax_amount)}</dd></div></>}
        <div className="local-fiscal-total"><dt>Total</dt><dd>{fiscalMoney(sample.total)}</dd></div></dl>
    </section>}
  </SettingsCard>;
}
