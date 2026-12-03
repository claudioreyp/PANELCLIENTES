import { FiscalReceiptPreview } from "./FiscalReceiptPreview";
import { FiscalPdfActions } from "./FiscalPdfActions";
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Modal } from "../components/ui";
import type { OrderDetail } from "../types";
import { useIdentityLookup } from "./identityLookup";
import { allFilesReady, awaitsFiscalReview, canPrintDocument, useFiscalDocumentUpdates } from "./useFiscalDocumentUpdates";
import { downloadFiscalArtifact, downloadFiscalPdf, environmentLabel, fiscalApi, fiscalMoney, fiscalOriginalPdfLabel, fiscalPdfFormatLabel, fiscalProviderMessage, fiscalStatusLabel, fiscalTerminal, fiscalTypeLabel, type FiscalDocument, type FiscalPreview, type FiscalRequest, type FiscalSettings, type FiscalType } from "./api";

type Intent = { key: string; request: FiscalRequest & { preview_hash: string }; documentId?: string };
type CustomerIdentification = "DNI" | "RUC" | "none";
export type PreparedSaleAction = { issue: () => void };
type Props = { commercial?: boolean; delegated?: boolean; order: OrderDetail; type: FiscalType; scope: string; original?: FiscalDocument; existingId?: string; initialDocument?: FiscalDocument; onClose: () => void; onDocument: (document: FiscalDocument) => void; onReservedAfterClose?: (document: FiscalDocument) => void; detailsOnly?: boolean; hidden?: boolean; preparedAction?: Ref<PreparedSaleAction>; onSaveBuyer?: (label: string, issuerRuc: string) => void };
function readIntent(key: string): Intent | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null") as Intent | null;
    return value && typeof value.key === "string" && value.request?.preview_hash && value.request?.order_id ? value : null;
  } catch { return null; }
}
const describe = (value: unknown) => typeof value === "string" ? value : value && typeof value === "object" && "message" in value ? String(value.message) : "Revisa el estado del comprobante.";

export function FiscalEmissionDialog({ commercial = false, delegated = false, order, type, scope, original, existingId, initialDocument, onClose, onDocument, onReservedAfterClose, detailsOnly = false, hidden, preparedAction, onSaveBuyer }: Props) {
  const isNote = type === "07" || type === "08";
  const storageKey = `escalar.fiscal.intent:${scope}:${order.id}${isNote ? `:${type}:${original?.id || "missing"}` : ""}`;
  const [intent, setIntent] = useState(() => readIntent(storageKey));
  const [documentType, setDocumentType] = useState<CustomerIdentification>(intent ? intent.request.customer.document_type ?? "none" : type === "01" ? "RUC" : "DNI");
  const [number, setNumber] = useState(intent?.request.customer.document_number || "");
  const [enteredName, setEnteredName] = useState<string | null>(intent?.request.customer.name ?? null);
  const [identificationRequested, setIdentificationRequested] = useState(intent?.request.buyer_identification_requested === true);
  const [email, setEmail] = useState(intent?.request.customer.email || "");
  const [reason, setReason] = useState(intent?.request.reason || "");
  const [adjustment, setAdjustment] = useState(intent?.request.adjustment_amount || (type === "07" ? original?.total || "" : ""));
  const [preview, setPreview] = useState<FiscalPreview | null>(null);
  const [settings, setSettings] = useState<FiscalSettings | null>(null);
  const [document, setDocument] = useState<FiscalDocument | null>(initialDocument ?? null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!initialDocument);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(Boolean(intent));
  const confirmationTime = useRef<number | null>(null);
  const [printWaitMs, setPrintWaitMs] = useState<number | null>(null);
  const [submittedHere, setSubmittedHere] = useState(false);
  const busyRef = useRef(false);
  const preparedRequest = useRef<FiscalRequest | null>(null);
  const reconcileIntent = useRef<{ id: string; key: string } | null>(null);
  const active = useRef(true);
  const id = useId();
  const effectiveType = (document?.document_type as FiscalType) || intent?.request.document_type || type;
  const eligible = isNote ? original?.local_status === "accepted" : order.payment_status === "paid" && Number(order.remaining_amount) <= 0 && order.delivery_fee_status !== "pending_quote";
  const production = settings?.issuer?.environment === "production";
  const paused = production && !settings.production_enabled;
  const directSale = production && !paused && !isNote;
  const issueLabel = effectiveType === "01" ? "Emitir factura en producción" : "Emitir boleta en producción";
  const canReview = !!settings?.configured && (!commercial || production) && (!paused || (!commercial && settings.production_preview_enabled === true));
  const canConfirm = canReview && !paused && preview?.emission_allowed === true && preview.issues.length === 0;
  const canInvoice = settings?.issuer?.tax_regime !== "NRUS";
  const nrusBoleta = effectiveType === "03" && settings?.issuer?.tax_regime === "NRUS";
  const receiptTotal = /^\d+(?:\.\d+)?$/.test(String(order.total)) ? Number(order.total) : NaN;
  const allowsAnonymous = effectiveType === "03" && (commercial || (!production && nrusBoleta));
  const mayOmitIdentity = allowsAnonymous && receiptTotal <= 700 && !identificationRequested;
  const identifiedBoleta = effectiveType === "03" && (receiptTotal > 700 || identificationRequested);
  const needsRucName = effectiveType === "03" && documentType === "RUC" && (production || settings?.issuer?.environment === "development");
  const nameRequired = effectiveType === "01" || identifiedBoleta || needsRucName;
  const identity = useIdentityLookup("buyer", documentType, number, canReview && !loading && !isNote && !intent && !existingId && !document && eligible && (effectiveType !== "01" || canInvoice), order.id);
  const name = enteredName ?? identity.name ?? "";
  const awaitingName = identity.loading && enteredName === null;
  const locked = busy || Boolean(intent) || Boolean(document);
  const title = effectiveType === "03" ? "Boleta de venta" : fiscalTypeLabel(effectiveType);
  const showTicket = !!document && !detailsOnly && ["01", "03"].includes(document.document_type);
  const readyToPrint = !!document && !showTicket && canPrintDocument(document);
  useLayoutEffect(() => {
    const start = confirmationTime.current;
    if (!readyToPrint || start === null) return;
    // This frame presents "Listo para imprimir" after React has committed the printable result.
    const frame = window.requestAnimationFrame(() => {
      setPrintWaitMs(performance.now() - start);
      confirmationTime.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [readyToPrint]);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    if (initialDocument) return;
    let active = true;
    void Promise.all([fiscalApi<FiscalSettings>(delegated ? "/sales-profile" : "/settings"), fiscalApi<{ items: FiscalDocument[] }>(`/documents?order_id=${order.id}`)]).then(([nextSettings, documents]) => {
      if (!active) return;
      setSettings(nextSettings);
      const scoped = documents.items.filter(item => !commercial || item.environment === "production");
      const existing = scoped.find(item => existingId ? item.id === existingId : isNote ? item.id === intent?.documentId : ["01", "03"].includes(item.document_type));
      if (existing) {
        setDocument(existing); setUncertain(false); onDocument(existing);
        if (existing.environment === "production") sessionStorage.removeItem(storageKey);
      }
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "No se pudo comprobar el estado fiscal del pedido."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [commercial, delegated, order.id, onDocument, existingId, initialDocument, isNote, intent?.documentId, storageKey]);

  const updateStatus = useCallback((next: FiscalDocument) => { setDocument(next); onDocument(next); }, [onDocument]);
  useFiscalDocumentUpdates(busy || showTicket ? null : document, updateStatus, true);

  function invalidate() { setPreview(null); preparedRequest.current = null; setConfirmed(false); setError(""); }
  function changeIdentification(value: CustomerIdentification) {
    setDocumentType(value);
    setNumber("");
    setEnteredName(null); setEmail("");
    invalidate();
  }
  function request(): FiscalRequest {
    if (isNote && original) return { order_id: order.id, expected_version: order.version, document_type: effectiveType, customer: original.snapshot.customer, original_document_id: original.id, reason: reason.trim(), reason_code: type === "07" ? "01" : "02", adjustment_amount: adjustment };
    return { order_id: order.id, expected_version: order.version, document_type: effectiveType, ...(effectiveType === "03" && identificationRequested ? { buyer_identification_requested: true } : {}), customer: documentType === "none" ? {} : { document_type: documentType, document_number: number, ...(name.trim() ? { name: name.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}) } };
  }
  function validCustomer() {
    if (isNote) {
      if (!original || original.local_status !== "accepted") { setError("Selecciona un comprobante original aceptado."); return false; }
      if (reason.trim().length < 5) { setError("Describe el motivo de la nota con al menos cinco caracteres."); return false; }
      if (!/^[0-9]{1,8}(\.[0-9]{1,2})?$/.test(adjustment) || Number(adjustment) <= 0) { setError("Introduce un importe positivo con un máximo de dos decimales."); return false; }
      return true;
    }
    if (documentType === "none") {
      if (!mayOmitIdentity) setError("Identifica al cliente para emitir esta boleta.");
      return mayOmitIdentity;
    }
    const digits = documentType === "DNI" ? 8 : 11;
    if (!new RegExp(`^[0-9]{${digits}}$`).test(number)) { setError(`Introduce ${digits} dígitos para el ${documentType}.`); return false; }
    if (effectiveType === "01" && !name.trim()) { setError("Completa la razón social para preparar la factura fiscal."); return false; }
    if (nameRequired && !name.trim()) { setError(documentType === "RUC" ? "Completa la razón social del cliente para esta boleta." : "Completa el nombre del cliente para esta boleta."); return false; }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError("Revisa el correo electrónico del cliente."); return false; }
    return true;
  }
  function saveBuyer() {
    if (directSale && settings.issuer && !busyRef.current && !loading && !awaitingName && eligible && validCustomer()) {
      onSaveBuyer?.(documentType === "none" ? "Cliente sin documento" : [documentType, number, name.trim()].filter(Boolean).join(" "), settings.issuer.ruc);
    }
  }
  // A prepared menu entry and the buyer form share this explicit click handler.
  useImperativeHandle(preparedAction, () => ({ issue: () => { if (directSale) void prepare("issue"); } }));
  function measurementStart() {
    return (production || (/^\/pedidos\/?$/.test(window.location.pathname) && new URLSearchParams(window.location.search).get("medir") === "1"))
      ? performance.now() : null;
  }
  async function prepare(action: "review" | "refresh" | "issue" = "review") {
    if (busyRef.current || loading || !canReview || awaitingName || !eligible || intent || document || existingId || !validCustomer()) return;
    const issue = action === "issue";
    if (issue && (!directSale || (effectiveType === "01" && !canInvoice))) return;
    const startedAt = issue ? measurementStart() : null;
    busyRef.current = true; setBusy(true); setError("");
    const draftRequest = action === "refresh" && preparedRequest.current ? preparedRequest.current : request();
    try {
      const configuration = action === "refresh" ? await fiscalApi<FiscalSettings>(delegated ? "/sales-profile" : "/settings") : settings;
      if (!configuration?.configured || configuration.issuer?.environment !== settings?.issuer?.environment) throw new Error("El emisor cambió. Vuelve a abrir el pedido.");
      const next = await fiscalApi<FiscalPreview>("/previews", { method: "POST", body: JSON.stringify(draftRequest) });
      if (!active.current) return;
      if (next.environment !== configuration.issuer?.environment) throw new Error("El ambiente del emisor cambió. Vuelve a abrir el pedido.");
      if (issue) {
        if (!next.emission_allowed || next.issues.length || !next.preview_hash) {
          throw new Error(next.issues.map(describe).join(" ") || "El servidor no ha habilitado la emisión de este comprobante.");
        }
        if (next.snapshot.order_id !== order.id || next.snapshot.document_type !== type || next.snapshot.order_version !== order.version
          || next.snapshot.issuer.ruc !== configuration.issuer.ruc || Number(next.snapshot.total) !== Number(order.total)
          || Number(next.snapshot.delivery_fee) !== Number(order.delivery_fee)) {
          throw new Error("El pedido o el emisor cambió. Vuelve a abrir el pedido para comprobar los importes.");
        }
        if ((next.snapshot.customer.document_type || "") !== (draftRequest.customer.document_type || "") || (next.snapshot.customer.document_number || "") !== (draftRequest.customer.document_number || "")) {
          throw new Error("El documento del comprador no coincide. Revisa sus datos antes de emitir.");
        }
        await reserve({ key: `fiscal-${crypto.randomUUID()}`, request: { ...draftRequest, preview_hash: next.preview_hash } }, startedAt, false);
        return;
      }
      preparedRequest.current = draftRequest;
      setSettings(configuration); setPreview(next); setConfirmed(false);
    }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "No se pudo preparar el comprobante. Actualiza el pedido y revisa el perfil fiscal."); }
    finally { busyRef.current = false; if (active.current) setBusy(false); }
  }
  async function submit(recover = false) {
    if (busyRef.current || loading || !settings?.configured) return;
    if (paused) {
      if (!recover || !intent) return;
      busyRef.current = true; setBusy(true); setError("");
      try {
        const result = await fiscalApi<{ items: FiscalDocument[] }>(`/documents?order_id=${order.id}`);
        if (!active.current) return;
        const found = result.items.find(item => item.environment === "production" && (intent.documentId
          ? item.id === intent.documentId
          : !isNote && item.document_type === intent.request.document_type));
        if (found) {
          setDocument(found); setUncertain(false); onDocument(found); sessionStorage.removeItem(storageKey);
        } else setError("El comprobante aún no figura en el historial del pedido. Conserva este intento para su revisión.");
      } catch (cause) {
        if (active.current) setError(cause instanceof Error ? cause.message : "No se pudo consultar el historial del pedido.");
      } finally {
        busyRef.current = false;
        if (active.current) setBusy(false);
      }
      return;
    }
    if (!recover && (!canConfirm || !confirmed)) return;
    const startedAt = !recover && !intent ? measurementStart() : null;
    const nextIntent = intent || (preview && preparedRequest.current ? { key: `fiscal-${crypto.randomUUID()}`, request: { ...preparedRequest.current, preview_hash: preview.preview_hash } } : null);
    if (nextIntent) await reserve(nextIntent, startedAt, recover);
  }
  async function reserve(nextIntent: Intent, startedAt: number | null, recover: boolean) {
    try { sessionStorage.setItem(storageKey, JSON.stringify(nextIntent)); }
    catch { setError("No se pudo conservar la operación en esta pestaña. Habilita el almacenamiento local antes de confirmar."); return; }
    if (startedAt !== null) confirmationTime.current = startedAt;
    if (!recover && !intent) setSubmittedHere(true);
    setIntent(nextIntent); setUncertain(false); setError(""); busyRef.current = true; setBusy(true);
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 20000);
    try {
      const next = await fiscalApi<FiscalDocument>("/documents", { method: "POST", body: JSON.stringify(nextIntent.request), idempotencyKey: nextIntent.key, signal: abort.signal });
      if (next.order_id !== order.id || next.document_type !== nextIntent.request.document_type || next.environment !== settings?.issuer?.environment) {
        throw new Error("La respuesta fiscal no coincide con el pedido. Recupera el resultado desde el historial.");
      }
      if (next.environment === "production") sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify({ ...nextIntent, documentId: next.id }));
      if (active.current) { setDocument(next); onDocument(next); }
      else onReservedAfterClose?.(next);
    } catch (cause) {
      // The local service may already have committed. Preserve the exact request and key.
      if (active.current) { setUncertain(true); setError(cause instanceof Error ? cause.message : "No recibimos el resultado. Conservamos la operación para recuperarla sin crear otra emisión."); }
    } finally { window.clearTimeout(timer); busyRef.current = false; if (active.current) setBusy(false); }
  }
  async function refresh() {
    if (!document || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    const needsReconciliation = !fiscalTerminal(document.local_status) || (document.local_status === "accepted" && !allFilesReady(document));
    try {
      if (needsReconciliation && reconcileIntent.current?.id !== document.id) reconcileIntent.current = { id: document.id, key: `fiscal-reconcile-${crypto.randomUUID()}` };
      const path = `/documents/${encodeURIComponent(document.id)}`;
      const next = needsReconciliation ? await fiscalApi<FiscalDocument>(`${path}/reconcile`, { method: "POST", idempotencyKey: reconcileIntent.current!.key }) : await fiscalApi<FiscalDocument>(path);
      reconcileIntent.current = null;
      if (active.current) { setDocument(next); onDocument(next); }
    }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "No se pudo comprobar el estado."); }
    finally { busyRef.current = false; if (active.current) setBusy(false); }
  }
  async function pdf(artifactId: string) {
    if (!document || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    try { const artifact = document.artifacts.find(item => item.id === artifactId); if (artifact?.kind === "pdf") await downloadFiscalPdf(document, artifactId); else await downloadFiscalArtifact(document, artifactId); }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "No se pudo descargar el PDF. Reintenta."); }
    finally { busyRef.current = false; if (active.current) setBusy(false); }
  }
  if (hidden) return null;
  if (!isNote && !document && busy && (directSale || intent) && !uncertain) return <Modal title={title} dismissOnBackdrop={false} onClose={onClose} className="receipt-customer-dialog local-fiscal-dialog">
    <p role="status">Registrando la emisión. El ticket se abrirá aquí.</p>
  </Modal>;
  if (document && showTicket) return <Modal title={title} dismissOnBackdrop={false} onClose={onClose} className="receipt-customer-dialog local-fiscal-dialog">
    <FiscalReceiptPreview document={document} branchId={order.branch_id} onUpdate={updateStatus} confirmedAt={confirmationTime.current} />
  </Modal>;
  return <Modal title={detailsOnly ? "Estado y archivos fiscales" : title} onClose={onClose} className="receipt-customer-dialog local-fiscal-dialog">
    {(document?.environment || preview?.environment || settings?.issuer?.environment) && <p className="receipt-demo-note">
      {environmentLabel(document?.environment ?? preview?.environment ?? settings?.issuer?.environment ?? "")}
      {((document?.environment ?? preview?.environment ?? settings?.issuer?.environment) === "production")
        ? (!document && !paused && " · Al confirmar se enviará el comprobante a APISUNAT para su emisión.")
        : " · Comprobante sin validez tributaria."}
    </p>}
    {paused && !document && <p className="receipt-field-hint" role="status">La emisión en producción está pausada. {canReview && "Puedes revisar el comprobante antes de emitirlo."}</p>}
    {loading && <p role="status">Comprobando el estado fiscal del pedido…</p>}
    {error && <p className="local-fiscal-error" role="alert">{error}</p>}
    {!eligible && !document && <p className="local-fiscal-error">{isNote ? "La nota requiere un comprobante original aceptado." : "Para emitir, el pedido debe estar totalmente pagado y el costo de envío debe ser definitivo."}</p>}
    {effectiveType === "01" && !canInvoice && !document && <p className="local-fiscal-error">El régimen Nuevo RUS no permite preparar una factura.</p>}
    {!document && !preview && (!intent || (directSale && busy && !uncertain)) && <form onSubmit={event => { event.preventDefault(); if (!directSale) void prepare(); }} noValidate>
      {directSale && <p>Pedido #{order.folio ?? order.number} · Envío {fiscalMoney(order.delivery_fee)} · <strong>Total {fiscalMoney(order.total)}</strong></p>}
      {isNote ? <fieldset className="receipt-customer-fields" disabled={locked || loading}>
        <legend>Ajuste del comprobante</legend>
        <p>Original: {original?.series}-{String(original?.number || "").padStart(8, "0")} · {fiscalMoney(original?.total || "0")}</p>
        <p className="receipt-field-hint">{type === "07" ? "Motivo 01: anulación íntegra del comprobante." : "Motivo 02: aumento en el valor."} Esta nota no modifica el pedido, sus pagos ni registra devoluciones.</p>
        <label htmlFor={`${id}-reason`}>Motivo<input id={`${id}-reason`} maxLength={500} value={reason} onChange={e => { setReason(e.target.value); invalidate(); }} /></label>
        <label htmlFor={`${id}-adjustment`}>Importe de la nota (S/)<input id={`${id}-adjustment`} inputMode="decimal" readOnly={type === "07"} value={adjustment} onChange={e => { setAdjustment(e.target.value); invalidate(); }} /></label>
      </fieldset> : <fieldset className="receipt-customer-fields" disabled={locked || loading}>
        <legend>Cliente del comprobante</legend>
        <div className="receipt-document-row"><label htmlFor={`${id}-type`}>Documento<select id={`${id}-type`} value={documentType} onChange={e => changeIdentification(e.target.value as CustomerIdentification)}><option value="DNI" disabled={effectiveType === "01"}>DNI</option><option value="RUC" disabled={commercial && nrusBoleta}>RUC</option>{allowsAnonymous && <option value="none" disabled={!mayOmitIdentity}>Sin documento</option>}</select></label>
          {documentType !== "none" && <label htmlFor={`${id}-number`}>Número de {documentType}<input id={`${id}-number`} inputMode="numeric" autoComplete="off" aria-describedby={`${id}-identity`} maxLength={documentType === "DNI" ? 8 : 11} value={number} onChange={e => { setNumber(e.target.value); setEnteredName(null); if (number.length === (documentType === "DNI" ? 8 : 11)) setEmail(""); invalidate(); }} /></label>}</div>
        {documentType !== "none" && <><p id={`${id}-identity`} className="receipt-field-hint" role="status">{identity.message || (documentType === "RUC" ? "La razón social se busca en el padrón de SUNAT." : "Ingresa los 8 dígitos del DNI para buscar el nombre.")}</p>
        <label htmlFor={`${id}-name`}>{documentType === "RUC" ? "Razón social" : "Nombre del cliente"}{effectiveType === "01" ? " (para la factura)" : nameRequired ? "" : " (opcional)"}<input id={`${id}-name`} autoComplete="off" maxLength={200} required={nameRequired} value={name} onChange={e => { setEnteredName(e.target.value); invalidate(); }} /></label>
        {identity.name && enteredName !== null && enteredName !== identity.name && <div className="fiscal-name-suggestion"><span>Nombre encontrado <strong>{identity.name}</strong></span><button type="button" className="receipt-saved-client" onClick={() => { setEnteredName(null); invalidate(); }}>Usar este nombre</button></div>}
        <label htmlFor={`${id}-email`}>Correo del cliente (opcional)<input id={`${id}-email`} type="email" autoComplete="off" maxLength={254} value={email} onChange={e => { setEmail(e.target.value); invalidate(); }} /></label>
        {effectiveType === "03" && receiptTotal > 700 && <p className="receipt-field-hint">Para boletas mayores a S/ 700, ingresa el documento y el nombre del cliente.</p>}
        {needsRucName && !identifiedBoleta && <p className="receipt-field-hint">Para emitir una boleta con RUC, APISUNAT requiere la razón social.</p>}</>}
        {effectiveType === "03" && !(receiptTotal > 700) && <label className="local-fiscal-check"><input type="checkbox" checked={identificationRequested} onChange={e => {
          setIdentificationRequested(e.target.checked);
          if (e.target.checked && documentType === "none") changeIdentification("DNI");
          else invalidate();
        }} /><span>El cliente solicita una boleta a su nombre</span></label>}
      </fieldset>}
      <div className="modal-form-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancelar</button>
        {directSale && onSaveBuyer && <button type="button" className="button button-secondary" disabled={locked || loading || awaitingName || !eligible} onClick={saveBuyer}>Guardar datos en este pedido</button>}
        <button type={directSale ? "button" : "submit"} className="button button-primary" onClick={directSale ? () => void prepare("issue") : undefined}
          disabled={busy || loading || awaitingName || !canReview || !eligible || (effectiveType === "01" && !canInvoice)}>{directSale ? issueLabel : busy ? "Preparando…" : "Revisar comprobante"}</button></div>
    </form>}
    {preview && (!intent || (busy && !uncertain)) && <section className="local-fiscal-server-preview" aria-label="Resumen calculado por el servidor">
      <div className="local-fiscal-review-heading"><h3>Revisa antes de confirmar</h3><button type="button" className="receipt-saved-client" disabled={busy} onClick={invalidate}>Editar datos</button></div><p>{preview.snapshot.issuer.legal_name} · RUC {preview.snapshot.issuer.ruc}</p>
      <p>{preview.snapshot.customer.document_type ? <>{preview.snapshot.customer.name || "Cliente sin nombre"} · {preview.snapshot.customer.document_type} {preview.snapshot.customer.document_number}</> : "Cliente sin documento"}</p>
      {isNote && <p>{preview.snapshot.original_file_name} · {preview.snapshot.reason}</p>}
      <ul className="local-fiscal-item-list">{preview.snapshot.items.map((item, index) => <li key={`${item.order_item_id}-${index}`}><span>{item.quantity} × {item.description}</span><strong>{fiscalMoney(item.total)}</strong></li>)}</ul>
      <dl className="local-fiscal-summary">
        <div><dt>Descuento</dt><dd>{fiscalMoney(preview.snapshot.discount)}</dd></div>
        <div><dt>Envío</dt><dd>{fiscalMoney(preview.snapshot.delivery_fee)}</dd></div>
        {preview.snapshot.issuer.tax_regime !== "NRUS" && <>
          <div><dt>Base imponible</dt><dd>{fiscalMoney(preview.snapshot.taxable_base)}</dd></div>
          <div><dt>IGV</dt><dd>{fiscalMoney(preview.snapshot.tax_amount)}</dd></div>
        </>}
        <div className="local-fiscal-total"><dt>Total</dt><dd>{fiscalMoney(preview.snapshot.total)}</dd></div>
      </dl>
      {preview.issues.length > 0 && <ul className="local-fiscal-error">{preview.issues.map((issue, index) => <li key={index}>{describe(issue)}</li>)}</ul>}
      {production && (paused || preview.issues.some(issue => issue.code === "FISCAL_PILOT_PAUSED")) && <button
        type="button" className="button button-secondary" disabled={busy} onClick={() => void prepare("refresh")}>
        <RefreshCw size={16} aria-hidden="true" />{busy ? "Actualizando…" : "Actualizar estado de emisión"}</button>}
      <label className="local-fiscal-check"><input type="checkbox" checked={confirmed} disabled={!canConfirm || busy} onChange={e => setConfirmed(e.target.checked)} /><span>Revisé el cliente, los productos y el total. Confirmo la emisión en {environmentLabel(preview.environment).toLowerCase()}.</span></label>
      <button className="button button-primary local-fiscal-confirm" type="button" disabled={!confirmed || !canConfirm || busy} onClick={() => void submit()}>Confirmar emisión en {environmentLabel(preview.environment).toLowerCase()}</button>
    </section>}
    {busy && intent && <p role="status">Registrando la emisión. Conservamos el identificador de esta operación…</p>}
    {uncertain && !document && <section className="local-fiscal-result" aria-label="Resultado por confirmar"><h3>Resultado por confirmar</h3><p>{intent?.request.customer.document_type ? <>{intent.request.customer.document_type} {intent.request.customer.document_number}{intent.request.customer.name ? ` · ${intent.request.customer.name}` : ""}</> : "Cliente sin documento"}</p><p>La respuesta se interrumpió. Conservamos la misma operación; recupera su resultado antes de intentar otra emisión.</p><button className="button button-secondary" type="button" disabled={busy || loading} onClick={() => void submit(true)}><RefreshCw aria-hidden="true" />Recuperar resultado</button></section>}
    {document && <section className="local-fiscal-result" aria-label="Estado del comprobante"><p className={`local-fiscal-status fiscal-${document.local_status}`} role="status">{fiscalStatusLabel(document.local_status)}</p><h3>{document.series}-{String(document.number).padStart(8, "0")}</h3><p>{environmentLabel(document.environment)} · Total {fiscalMoney(document.total)}</p>
      {document.environment === "mock" && <p className="receipt-field-hint">Resultado del simulador local. No representa una aceptación de SUNAT.</p>}
      {(readyToPrint || document.local_status === "accepted") && <p role="status" className="receipt-field-hint">{readyToPrint
        ? "Listo para imprimir" : "Preparando el archivo para imprimir…"}</p>}
      {readyToPrint && printWaitMs !== null && <p className="receipt-field-hint">Desde la confirmación hasta «Listo para imprimir» · {(printWaitMs / 1000).toFixed(1).replace(".", ",")} s</p>}
      {awaitsFiscalReview(document) && <p>Conserva este número. El estado se actualizará aquí cuando se confirme el resultado.</p>}
      {document.faults.length > 0 && <ul className="local-fiscal-error" role="alert">{document.faults.map((fault, index) => <li key={index}>{fiscalProviderMessage(fault)}</li>)}</ul>}
      {document.notes.length > 0 && <ul>{document.notes.map((note, index) => <li key={index}>{fiscalProviderMessage(note, "El comprobante tiene una observación.")}</li>)}</ul>}
      {isNote && readyToPrint && <FiscalPdfActions document={document} preloadTicket={submittedHere} disabled={busy} onDownload={id => void pdf(id)} />}
      <div className="local-fiscal-result-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw aria-hidden="true" />Comprobar estado</button></div>
      {["accepted", "rejected", "exception"].includes(document.local_status) && <div className="local-fiscal-result-actions">
        {document.artifacts.filter(artifact => artifact.kind !== "pdf" || (detailsOnly && document.local_status === "accepted")).map(artifact =>
          <button key={artifact.id} type="button" className="button button-secondary" disabled={busy} onClick={() => void pdf(artifact.id)}>
            <Download aria-hidden="true" />Descargar {artifact.kind === "pdf"
              ? `${fiscalOriginalPdfLabel(document.environment)} · ${fiscalPdfFormatLabel(artifact.format)}` : artifact.kind.toUpperCase()}
          </button>)}
      </div>}
    </section>}
    {(intent || document) && <div className="modal-form-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cerrar</button></div>}
  </Modal>;
}
