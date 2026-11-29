import { useEffect, useState } from "react";
import { FiscalPdfPages } from "./FiscalPdfPages";
import { readThermalSample } from "./api";
import "./fiscal-print.css";

type Props = {
  kind: "boleta" | "factura"; width: 58 | 80; logoDataUrl: string | null; footer: string; subtitle: string;
  businessName?: string; branchName?: string;
};

export function FiscalTicketSample({ kind, width, logoDataUrl, footer, subtitle }: Props) {
  const [file, setFile] = useState<{ kind: Props["kind"]; width: Props["width"]; blob: Blob } | null>(null);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setUpdating(true); setError("");
    const timer = window.setTimeout(() => {
      void readThermalSample({ document_type: kind === "factura" ? "01" : "03", width, logo_data_url: logoDataUrl || null, footer, subtitle }, controller.signal)
        .then(pdf => { if (!controller.signal.aborted) setFile({ kind, width, blob: pdf }); })
        .catch(cause => {
          if (!controller.signal.aborted) { setFile(null); setError(cause instanceof Error ? cause.message : "No se pudo cargar la muestra."); }
        }).finally(() => { if (!controller.signal.aborted) setUpdating(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [kind, width, logoDataUrl, footer, subtitle, attempt]);
  return <div className="local-pdf-view fiscal-ticket-sample" data-format={`ticket${width}mm`} aria-busy={updating}>
    {file && file.kind === kind && file.width === width ? <FiscalPdfPages key={`${kind}-${width}`} blob={file.blob} /> : error
      ? <div role="alert"><p>{error}</p><button type="button" className="button button-secondary" onClick={() => setAttempt(value => value + 1)}>Reintentar muestra</button></div>
      : <p role="status">Preparando la muestra de {kind}…</p>}
  </div>;
}
