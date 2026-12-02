import { useEffect, useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Modal } from "../components/ui";
import { api } from "../lib/api";
import { useTenant } from "../lib/tenant";
import { renderThermalBody, renderThermalDocument, thermalPrintCss, type ThermalPrintTemplate } from "../lib/thermal-print";
import type { OrderDetail } from "../types";
import "../components/settings/printing-settings.css";

type CustomerTemplate = { paper_width_mm: 58 | 80; template: ThermalPrintTemplate };
const previewCss = thermalPrintCss.replaceAll(".thermal-document", ".order-note-preview .thermal-document");

export function OrderNotePreview({ order, onClose }: { order: OrderDetail; onClose: () => void }) {
  const { context, branch } = useTenant();
  const [result, setResult] = useState<CustomerTemplate | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [file, setFile] = useState<{ html: string; url: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    void api<CustomerTemplate>(`/orders/${order.id}/printing/customer-template`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [order.id, attempt]);

  const rendered = useMemo(() => {
    if (!result) return null;
    const options = { order, paperWidth: result.paper_width_mm, template: result.template, businessName: context?.business.name,
      branchName: branch?.name, branchAddress: branch?.address };
    return { body: renderThermalBody(options), html: renderThermalDocument(options) };
  }, [result, order, context?.business.name, branch?.name, branch?.address]);

  useEffect(() => {
    if (!rendered) return;
    const url = URL.createObjectURL(new Blob([rendered.html], { type: "text/html;charset=utf-8" }));
    setFile({ html: rendered.html, url });
    return () => URL.revokeObjectURL(url);
  }, [rendered]);

  return <Modal title="Nota de venta" onClose={onClose} className="receipt-customer-dialog">
    {rendered ? <>
      <div className="order-note-preview printing-live-preview" role="region" aria-label="Vista de la nota de venta">
        <style>{previewCss}</style>
        {/* The same thermal renderer escapes all order text and validates the inline logo. */}
        <div dangerouslySetInnerHTML={{ __html: rendered.body }} />
      </div>
      {file?.html === rendered.html && <div className="modal-form-actions"><a className="button button-primary"
        href={file.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={17} aria-hidden="true" />Abrir nota para imprimir</a></div>}
    </> : error ? <div role="alert"><p>No se pudo cargar el formato de la nota de venta.</p>
      <button type="button" className="button button-secondary" onClick={() => setAttempt(value => value + 1)}>Reintentar</button></div>
      : <p role="status">Preparando la nota de venta…</p>}
  </Modal>;
}
