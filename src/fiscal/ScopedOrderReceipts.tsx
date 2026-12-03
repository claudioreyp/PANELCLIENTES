import { useCallback, useEffect, useRef, useState } from "react";
import { OrderPrintActions } from "../components/OrderPrintActions";
import { environmentLabel, fiscalApi, fiscalMoney, fiscalStatusLabel, fiscalTypeLabel, type FiscalDocument, type FiscalSettings, type FiscalType } from "./api";
import { FiscalEmissionDialog, type PreparedSaleAction } from "./FiscalEmissionDialog";
import { OrderNotePreview } from "./OrderNotePreview";
import { hasPosTicket, needsPrintUpdate, useFiscalDocumentUpdates } from "./useFiscalDocumentUpdates";
import "./fiscal.css";

import type { OrderReceiptProps } from "./OrderReceipts";

type Choice = { type: FiscalType; original?: FiscalDocument; existing?: FiscalDocument; detailsOnly?: boolean };

export default function ScopedOrderReceipts({ order, disabled, onPrint, children, userId, delegated, commercial }: OrderReceiptProps & { userId: number | string; delegated: boolean; commercial: boolean }) {
  const [documents, setDocuments] = useState<FiscalDocument[] | null>(null);
  const [config, setConfig] = useState<FiscalSettings | null>(null);
  const [configError, setConfigError] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [profileRevision, setProfileRevision] = useState(0);
  const [showNote, setShowNote] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [savedBuyer, setSavedBuyer] = useState<{ label: string; issuerRuc: string; version: number } | null>(null);
  const preparedAction = useRef<PreparedSaleAction | null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    let active = true;
    setConfig(null); setConfigError(false);
    void fiscalApi<FiscalSettings>(delegated ? "/sales-profile" : "/settings").then(result => {
      if (active) setConfig(result);
    }).catch(() => { if (active) setConfigError(true); });
    return () => { active = false; };
  }, [delegated, profileRevision, revision]);

  useEffect(() => {
    let active = true;
    setError(""); setDocuments(null);
    void fiscalApi<{ items: FiscalDocument[] }>(`/documents?order_id=${order.id}`).then(result => {
      if (active) setDocuments(result.items.filter(item => !commercial || item.environment === "production"));
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "No se pudo consultar el historial de comprobantes.");
    });
    return () => { active = false; };
  }, [commercial, delegated, order.id, revision]);

  const updateDocument = useCallback((document: FiscalDocument) => {
    if (!active.current || document.order_id !== order.id || (commercial && document.environment !== "production")) return;
    setDocuments(previous => {
      const saved = previous?.find(item => item.id === document.id);
      if (saved && (saved.version > document.version || (saved.local_status === "accepted"
        && (document.local_status !== "accepted" || saved.artifacts.length > document.artifacts.length)))) return previous;
      return [document, ...(previous ?? []).filter(item => item.id !== document.id)];
    });
  }, [commercial, order.id]);
  const pendingDocument = !choice && documents?.find(needsPrintUpdate);
  useFiscalDocumentUpdates(pendingDocument || null, updateDocument);

  function openExisting(document: FiscalDocument, detailsOnly = false) {
    setSavedBuyer(null);
    setChoice({
      type: document.document_type as FiscalType,
      existing: document, detailsOnly,
      original: documents?.find(item => item.id === document.snapshot.original_document_id),
    });
  }
  const regime = config?.issuer?.verified_at ? config.issuer.tax_regime : undefined;
  const production = config?.issuer?.environment === "production";
  const development = !commercial && config?.issuer?.environment === "development" && !config.production_enabled && !config.production_preview_enabled;
  const canReview = documents !== null && config?.configured && (development
    || (production && (config.production_enabled || (!commercial && config.production_preview_enabled === true))));
  const invoiceRegime = regime === "RER" || regime === "RMT" || regime === "GENERAL";
  const series = config?.issuer?.series?.filter(item => item.enabled) ?? [];
  function hasSeries(type: "01" | "03", prefix: "F" | "B") {
    const active = series.filter(item => item.document_type === type);
    return active.length === 1 && active[0].series.startsWith(prefix);
  }
  const canPrepareFactura = !!canReview && invoiceRegime && hasSeries("01", "F");
  const canPrepareBoleta = !!canReview && (regime === "NRUS" || invoiceRegime) && hasSeries("03", "B");
  const sale = documents?.find(doc => doc.document_type === "01" || doc.document_type === "03");
  const savedType = choice?.type;
  const preparedSale = savedBuyer && !sale && production && config?.production_enabled && savedBuyer.issuerRuc === config.issuer?.ruc
    && order.version === savedBuyer.version && (savedType === "01" || savedType === "03")
    ? { type: savedType, details: `${savedBuyer.label} · Total ${fiscalMoney(order.total)} (envío ${fiscalMoney(order.delivery_fee)})`, edit: () => setSavedBuyer(null) }
    : undefined;
  const fiscalHint = canPrepareBoleta || canPrepareFactura ? (!production || config?.production_enabled ? undefined : "Solo vista previa. La emisión en producción está pausada.") : configError ? "No pudimos consultar la configuración fiscal."
    : error ? "No se pudo verificar el acceso fiscal a este pedido."
    : !config || documents === null ? "Consultando el acceso fiscal del pedido…" : !config.configured ? "Vincula la sucursal en Configuración → SUNAT." : !canReview ? "La emisión en producción está pausada."
    : !regime ? "Verifica el régimen en Configuración → SUNAT." : "La sucursal necesita una serie activa para este régimen.";
  const print = <OrderPrintActions orderId={order.id} businessId={order.business_id} disabled={disabled}
    canPrepareBoleta={canPrepareBoleta} canPrepareFactura={canPrepareFactura} fiscalHint={fiscalHint} preparedSale={preparedSale}
    onMenuOpen={() => { setConfig(null); setConfigError(false); setProfileRevision(value => value + 1); }}
    onPrint={onPrint} onPreviewNote={() => setShowNote(true)} onFiscalPrepare={type => {
      if (sale) { openExisting(sale); return; }
      setSavedBuyer(null);
      if (preparedSale?.type === type) preparedAction.current?.issue();
      else setChoice({ type });
    }} />;
  const history = (documents?.length || error || configError) ? <section className="local-fiscal-history" aria-label="Comprobantes del pedido">
    <h3>Comprobantes del pedido</h3>
    {(error || configError) && <div role="alert"><p>{[error, configError && "No se pudo consultar el régimen del negocio."].filter(Boolean).join(" ")}</p><button className="button button-secondary" onClick={() => setRevision(value => value + 1)}>Volver a consultar</button></div>}
    {documents?.map(document => {
      const isSale = ["01", "03"].includes(document.document_type);
      return <div key={document.id}>
        <button type="button" className="local-fiscal-document-row" onClick={() => openExisting(document)}>
          <span><strong>{fiscalTypeLabel(document.document_type)} {document.series}-{String(document.number).padStart(8, "0")}</strong><small>{environmentLabel(document.environment)}{hasPosTicket(document) && " · Listo para imprimir"}</small></span>
          {!isSale && <span className={`local-fiscal-status fiscal-${document.local_status}`}>{fiscalStatusLabel(document.local_status)}</span>}
        </button>
        {isSale && <button type="button" className="receipt-saved-client" onClick={() => openExisting(document, true)}>Estado y archivos fiscales</button>}
      </div>;
    })}
  </section> : null;
  return <>
    {children({ print, history })}
    {showNote && <OrderNotePreview order={order} onClose={() => setShowNote(false)} />}
    {choice && <FiscalEmissionDialog key={`${userId}:${order.business_id}:${order.branch_id}:${order.id}:${choice.type}:${choice.existing?.id ?? choice.original?.id ?? ""}`} commercial={commercial} delegated={delegated} order={order} type={choice.type} original={choice.original}
      detailsOnly={choice.detailsOnly} existingId={choice.existing?.id} initialDocument={choice.existing} scope={`${userId}:${order.business_id}:${order.branch_id}`}
      hidden={!!savedBuyer} preparedAction={preparedAction} onSaveBuyer={(label, issuerRuc) => setSavedBuyer({ label, issuerRuc, version: order.version })}
      onDocument={updateDocument} onReservedAfterClose={updateDocument} onClose={() => setChoice(null)} />}
  </>;
}
