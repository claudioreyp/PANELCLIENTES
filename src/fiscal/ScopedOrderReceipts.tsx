import { useCallback, useEffect, useState } from "react";
import { OrderPrintActions } from "../components/OrderPrintActions";
import { environmentLabel, fiscalApi, fiscalStatusLabel, fiscalTypeLabel, type FiscalDocument, type FiscalSettings, type FiscalType } from "./api";
import { FiscalEmissionDialog } from "./FiscalEmissionDialog";
import "./fiscal.css";

import type { OrderReceiptProps } from "./OrderReceipts";

type Choice = { type: FiscalType; original?: FiscalDocument; existingId?: string };

export default function ScopedOrderReceipts({ order, disabled, onPrint, children, userId, delegated }: OrderReceiptProps & { userId: number | string; delegated: boolean }) {
  const [documents, setDocuments] = useState<FiscalDocument[]>([]);
  const [config, setConfig] = useState<FiscalSettings | null>(null);
  const [configError, setConfigError] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [choice, setChoice] = useState<Choice | null>(null);

  useEffect(() => {
    let active = true;
    setError("");
    setConfig(null); setConfigError(false);
    void fiscalApi<FiscalSettings>(delegated ? "/sales-profile" : "/settings").then(result => {
      if (active) setConfig(result);
    }).catch(() => { if (active) setConfigError(true); });
    void fiscalApi<{ items: FiscalDocument[] }>(`/documents?order_id=${order.id}`).then(result => {
      if (active) setDocuments(result.items);
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "No se pudo consultar el historial de comprobantes.");
    });
    return () => { active = false; };
  }, [delegated, order.id, revision]);

  const updateDocument = useCallback((document: FiscalDocument) => {
    setDocuments(previous => [document, ...previous.filter(item => item.id !== document.id)]);
  }, []);

  function openExisting(document: FiscalDocument) {
    setChoice({
      type: document.document_type as FiscalType,
      existingId: document.id,
      original: documents.find(item => item.id === document.snapshot.original_document_id),
    });
  }
  const regime = config?.issuer?.verified_at ? config.issuer.tax_regime : undefined;
  const issuing = config?.production_enabled === true && config.issuer?.environment === "production";
  const canPrepareFactura = issuing && (regime === "RER" || regime === "RMT" || regime === "GENERAL");
  const canPrepareBoleta = issuing && (regime === "NRUS" || canPrepareFactura);
  const fiscalHint = canPrepareBoleta ? undefined : configError ? "No pudimos consultar la configuración fiscal."
    : !config ? "Consultando el emisor…" : !issuing ? "La emisión en producción está pausada."
    : "Verifica el régimen en Configuración → SUNAT.";
  const print = <OrderPrintActions orderId={order.id} businessId={order.business_id} disabled={disabled}
    canPrepareBoleta={canPrepareBoleta} canPrepareFactura={canPrepareFactura} fiscalHint={fiscalHint}
    onPrint={onPrint} onFiscalPrepare={type => setChoice({ type })} />;
  const history = (documents.length > 0 || error || configError) ? <section className="local-fiscal-history" aria-label="Comprobantes del pedido">
    <h3>Comprobantes del pedido</h3>
    {(error || configError) && <div role="alert"><p>{[error, configError && "No se pudo consultar el régimen del negocio."].filter(Boolean).join(" ")}</p><button className="button button-secondary" onClick={() => setRevision(value => value + 1)}>Volver a consultar</button></div>}
    {documents.map(document => <div key={document.id}>
      <button type="button" className="local-fiscal-document-row" onClick={() => openExisting(document)}>
        <span><strong>{fiscalTypeLabel(document.document_type)} {document.series}-{String(document.number).padStart(8, "0")}</strong><small>{environmentLabel(document.environment)}</small></span>
        <span className={`local-fiscal-status fiscal-${document.local_status}`}>{fiscalStatusLabel(document.local_status)}</span>
      </button>
    </div>)}
  </section> : null;
  return <>
    {children({ print, history })}
    {choice && <FiscalEmissionDialog key={`${userId}:${order.business_id}:${order.branch_id}:${order.id}:${choice.type}:${choice.existingId ?? choice.original?.id ?? ""}`} delegated={delegated} order={order} type={choice.type} original={choice.original}
      existingId={choice.existingId} scope={`${userId}:${order.business_id}:${order.branch_id}`}
      onDocument={updateDocument} onClose={() => setChoice(null)} />}
  </>;
}
