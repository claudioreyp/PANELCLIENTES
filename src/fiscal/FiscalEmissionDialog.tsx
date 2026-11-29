import { FiscalPdfActions } from "./FiscalPdfActions";
import { useEffect, useId, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { Modal } from "../components/ui";
import type { OrderDetail } from "../types";
import { useIdentityLookup } from "./identityLookup";
import { downloadFiscalArtifact, downloadFiscalPdf, environmentLabel, fiscalApi, fiscalMoney, fiscalStatusLabel, fiscalTerminal, fiscalTypeLabel, type FiscalDocument, type FiscalPreview, type FiscalRequest, type FiscalSettings, type FiscalType } from "./api";

type Intent = { key: string; request: FiscalRequest & { preview_hash: string }; documentId?: string };
type CustomerIdentification = "DNI" | "RUC" | "none";
type Props = { delegated?: boolean; order: OrderDetail; type: FiscalType; scope: string; original?: FiscalDocument; existingId?: string; onClose: () => void; onDocument: (document: FiscalDocument) => void };
function readIntent(key: string): Intent | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null") as Intent | null;
    return value && typeof value.key === "string" && value.request?.preview_hash && value.request?.order_id ? value : null;
  } catch { return null; }
}
const describe = (value: unknown) => typeof value === "string" ? value : value && typeof value === "object" && "message" in value ? String(value.message) : "Revisa el estado del comprobante.";
const filesReady = (value: FiscalDocument) => ["A4", "A5", "ticket58mm", "ticket80mm"].every(format => value.artifacts.some(item => item.kind === "pdf" && item.format === format)) && ["xml", "cdr"].every(kind => value.artifacts.some(item => item.kind === kind));

export function FiscalEmissionDialog({ delegated = false, order, type, scope, original, existingId, onClose, onDocument }: Props) {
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
  const [document, setDocument] = useState<FiscalDocument | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(Boolean(intent));
  const busyRef = useRef(false);
  const preparedRequest = useRef<FiscalRequest | null>(null);
  const reconcileIntent = useRef<{ id: string; key: string } | null>(null);
  const active = useRef(true);
  const polls = useRef({ id: "", count: 0 });
  const id = useId();
  const effectiveType = (document?.document_type as FiscalType) || intent?.request.document_type || type;
  const eligible = isNote ? original?.local_status === "accepted" : order.payment_status === "paid" && Number(order.remaining_amount) <= 0 && order.delivery_fee_status !== "pending_quote";
  const production = settings?.issuer?.environment === "production";
  const paused = production && !settings.production_enabled;
  const canInvoice = settings?.issuer?.tax_regime !== "NRUS";
  const nrusBoleta = effectiveType === "03" && settings?.issuer?.tax_regime === "NRUS";
  const receiptTotal = /^\d+(?:\.\d+)?$/.test(String(order.total)) ? Number(order.total) : NaN;
  const mayOmitIdentity = !production && nrusBoleta && receiptTotal <= 700 && !identificationRequested;
  const identifiedBoleta = effectiveType === "03" && (receiptTotal > 700 || identificationRequested);
  const needsRucName = effectiveType === "03" && documentType === "RUC" && (production || settings?.issuer?.environment === "development");
  const nameRequired = effectiveType === "01" || identifiedBoleta || needsRucName;
  const identity = useIdentityLookup("buyer", documentType, number, !!settings && !paused && !loading && !isNote && !intent && !existingId && !document && eligible && (effectiveType !== "01" || canInvoice), order.id);
  const name = enteredName ?? identity.name ?? "";
  const awaitingName = identity.loading && enteredName === null;
  const locked = busy || Boolean(intent) || Boolean(document);
  const title = effectiveType === "03" ? "Boleta de venta" : fiscalTypeLabel(effectiveType);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([fiscalApi<FiscalSettings>(delegated ? "/sales-profile" : "/settings"), fiscalApi<{ items: FiscalDocument[] }>(`/documents?order_id=${order.id}`)]).then(([nextSettings, documents]) => {
      if (!active) return;
      setSettings(nextSettings);
      const existing = documents.items.find(item => existingId ? item.id === existingId : isNote ? item.id === intent?.documentId : ["01", "03"].includes(item.document_type));
      if (existing) {
        setDocument(existing); setUncertain(false); onDocument(existing);
        if (existing.environment === "production") sessionStorage.removeItem(storageKey);
      }
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "No se pudo comprobar el estado fiscal del pedido."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [delegated, order.id, onDocument, existingId, isNote, intent?.documentId, storageKey]);

  useEffect(() => {
    if (!document || ["unknown", "manual_review"].includes(document.local_status) || (fiscalTerminal(document.local_status) && (document.local_status !== "accepted" || filesReady(document)))) return;
    if (polls.current.id !== document.id) polls.current = { id: document.id, count: 0 };
    if (polls.current.count >= 12) return; // Bounded read polling; never resubmit an emission.
    let active = true;
    const timer = window.setTimeout(() => {
      polls.current.count += 1;
      void fiscalApi<FiscalDocument>(`/documents/${encodeURIComponent(document.id)}`).then(next => { if (active) { setDocument(next); onDocument(next); } }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "No se pudo actualizar el resultado. Usa Comprobar estado."); });
    }, 2500);
    return () => { active = false; window.clearTimeout(timer); };
  }, [document, onDocument]);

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
  async function prepare() {
    if (busyRef.current || loading || paused || awaitingName || !eligible || !validCustomer()) return;
    busyRef.current = true; setBusy(true); setError("");
    const draftRequest = request();
    try { const next = await fiscalApi<FiscalPreview>("/previews", { method: "POST", body: JSON.stringify(draftRequest) }); if (active.current) { if (next.environment !== settings?.issuer?.environment) throw new Error("El ambiente del emisor cambió. Vuelve a abrir el pedido."); preparedRequest.current = draftRequest; setPreview(next); setConfirmed(false); } }
    catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "No se pudo preparar el comprobante. Actualiza el pedido y revisa el perfil fiscal."); }
    finally { busyRef.current = false; if (active.current) setBusy(false); }
  }
  async function submit(recover = false) {
    if (busyRef.current || (!recover && (paused || !preview?.emission_allowed || preview.issues.length > 0 || !confirmed))) return;
    const nextIntent = intent || (preview && preparedRequest.current ? { key: `fiscal-${crypto.randomUUID()}`, request: { ...preparedRequest.current, preview_hash: preview.preview_hash } } : null);
    if (!nextIntent) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify(nextIntent)); }
    catch { setError("No se pudo conservar la operación en esta pestaña. Habilita el almacenamiento local antes de confirmar."); return; }
    setIntent(nextIntent); setUncertain(false); setError(""); busyRef.current = true; setBusy(true);
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 20000);
    try {
      const next = await fiscalApi<FiscalDocument>("/documents", { method: "POST", body: JSON.stringify(nextIntent.request), idempotencyKey: nextIntent.key, signal: abort.signal });
      if (next.environment === "production") sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify({ ...nextIntent, documentId: next.id }));
      if (active.current) { setDocument(next); onDocument(next); }
    } catch (cause) {
      // The local service may already have committed. Preserve the exact request and key.
      if (active.current) { setUncertain(true); setError(cause instanceof Error ? cause.message : "No recibimos el resultado. Conservamos la operación para recuperarla sin crear otra emisión."); }
    } finally { window.clearTimeout(timer); busyRef.current = false; if (active.current) setBusy(false); }
  }
  async function refresh() {
    if (!document || busyRef.current) return;
    busyRef.current = true; setBusy(true); setError("");
    const needsReconciliation = !fiscalTerminal(document.local_status) || (document.local_status === "accepted" && !filesReady(document));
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
  return <Modal title={title} onClose={onClose} className="receipt-customer-dialog local-fiscal-dialog">
    {(document?.environment || preview?.environment || settings?.issuer?.environment) && <p className="receipt-demo-note">
      {environmentLabel(document?.environment ?? preview?.environment ?? settings?.issuer?.environment ?? "")}
      {((document?.environment ?? preview?.environment ?? settings?.issuer?.environment) === "production")
        ? (!document && " · Al confirmar se enviará el comprobante a APISUNAT para su emisión.")
        : " · Comprobante sin validez tributaria."}
    </p>}
    {paused && !document && <p className="local-fiscal-error" role="status">La emisión en producción está pausada.</p>}
    {loading && <p role="status">Comprobando el estado fiscal del pedido…</p>}
    {error && <p className="local-fiscal-error" role="alert">{error}</p>}
    {!eligible && !document && <p className="local-fiscal-error">{isNote ? "La nota requiere un comprobante original aceptado." : "Para emitir, el pedido debe estar totalmente pagado y el costo de envío debe ser definitivo."}</p>}
    {effectiveType === "01" && !canInvoice && !document && <p className="local-fiscal-error">El régimen Nuevo RUS no permite preparar una factura.</p>}
    {!document && !preview && !intent && <form onSubmit={event => { event.preventDefault(); void prepare(); }} noValidate>
      {isNote ? <fieldset className="receipt-customer-fields" disabled={locked || loading}>
        <legend>Ajuste del comprobante</legend>
        <p>Original: {original?.series}-{String(original?.number || "").padStart(8, "0")} · {fiscalMoney(original?.total || "0")}</p>
        <p className="receipt-field-hint">{type === "07" ? "Motivo 01: anulación íntegra del comprobante." : "Motivo 02: aumento en el valor."} Esta nota no modifica el pedido, sus pagos ni registra devoluciones.</p>
        <label htmlFor={`${id}-reason`}>Motivo<input id={`${id}-reason`} maxLength={500} value={reason} onChange={e => { setReason(e.target.value); invalidate(); }} /></label>
        <label htmlFor={`${id}-adjustment`}>Importe de la nota (S/)<input id={`${id}-adjustment`} inputMode="decimal" readOnly={type === "07"} value={adjustment} onChange={e => { setAdjustment(e.target.value); invalidate(); }} /></label>
      </fieldset> : <fieldset className="receipt-customer-fields" disabled={locked || loading}>
        <legend>Cliente del comprobante</legend>
        <div className="receipt-document-row"><label htmlFor={`${id}-type`}>Documento<select id={`${id}-type`} value={documentType} onChange={e => changeIdentification(e.target.value as CustomerIdentification)}><option value="DNI" disabled={effectiveType === "01"}>DNI</option><option value="RUC">RUC</option>{nrusBoleta && !production && <option value="none" disabled={!mayOmitIdentity}>Sin documento</option>}</select></label>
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
      <div className="modal-form-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancelar</button><button className="button button-primary" disabled={busy || loading || awaitingName || !settings?.configured || paused || !eligible || (effectiveType === "01" && !canInvoice)}>{busy ? "Preparando…" : "Revisar comprobante"}</button></div>
    </form>}
    {preview && !intent && <section className="local-fiscal-server-preview" aria-label="Resumen calculado por el servidor">
      <div className="local-fiscal-review-heading"><h3>Revisa antes de confirmar</h3><button type="button" className="receipt-saved-client" onClick={invalidate}>Editar datos</button></div><p>{preview.snapshot.issuer.legal_name} · RUC {preview.snapshot.issuer.ruc}</p>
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
      <label className="local-fiscal-check"><input type="checkbox" checked={confirmed} disabled={!preview.emission_allowed || preview.issues.length > 0} onChange={e => setConfirmed(e.target.checked)} /><span>Revisé el cliente, los productos y el total. Confirmo la emisión en {environmentLabel(preview.environment).toLowerCase()}.</span></label>
      <button className="button button-primary local-fiscal-confirm" type="button" disabled={!confirmed || !preview.emission_allowed || preview.issues.length > 0 || busy} onClick={() => void submit()}>Confirmar emisión en {environmentLabel(preview.environment).toLowerCase()}</button>
    </section>}
    {busy && intent && <p role="status">Registrando la emisión. Conservamos el identificador de esta operación…</p>}
    {uncertain && !document && <section className="local-fiscal-result" aria-label="Resultado por confirmar"><h3>Resultado por confirmar</h3><p>{intent?.request.customer.document_type ? <>{intent.request.customer.document_type} {intent.request.customer.document_number}{intent.request.customer.name ? ` · ${intent.request.customer.name}` : ""}</> : "Cliente sin documento"}</p><p>La respuesta se interrumpió. Conservamos la misma operación; recupera su resultado antes de intentar otra emisión.</p><button className="button button-secondary" type="button" disabled={busy || loading} onClick={() => void submit(true)}><RefreshCw aria-hidden="true" />Recuperar resultado</button></section>}
    {document && <section className="local-fiscal-result" aria-label="Estado del comprobante"><p className={`local-fiscal-status fiscal-${document.local_status}`} role="status">{fiscalStatusLabel(document.local_status)}</p><h3>{document.series}-{String(document.number).padStart(8, "0")}</h3><p>{environmentLabel(document.environment)} · Total {fiscalMoney(document.total)}</p>
      {document.environment === "mock" && <p className="receipt-field-hint">Resultado del simulador local. No representa una aceptación de SUNAT.</p>}
      {document.local_status === "accepted" && !filesReady(document) && <p className="receipt-field-hint">Comprobante aceptado; algunos archivos aún están pendientes. «Comprobar estado» recupera los archivos sin emitir otro comprobante.</p>}
      {["unknown", "manual_review"].includes(document.local_status) && <p>El resultado requiere revisión. Conserva este número y consulta su estado; no generes otro comprobante para reemplazarlo.</p>}
      {document.faults.length > 0 && <ul className="local-fiscal-error">{document.faults.map((fault, index) => <li key={index}>{describe(fault)}</li>)}</ul>}
      {document.notes.length > 0 && <ul>{document.notes.map((note, index) => <li key={index}>{describe(note)}</li>)}</ul>}
      <div className="local-fiscal-result-actions"><button type="button" className="button button-secondary" disabled={busy} onClick={() => void refresh()}><RefreshCw aria-hidden="true" />Comprobar estado</button></div>
      {document.local_status === "accepted" && <FiscalPdfActions document={document} disabled={busy} onDownload={id => void pdf(id)} />}
      {["accepted", "rejected", "exception"].includes(document.local_status) && <div className="local-fiscal-result-actions">{document.artifacts.filter(artifact => artifact.kind !== "pdf").map(artifact => <button key={artifact.id} type="button" className="button button-secondary" disabled={busy} onClick={() => void pdf(artifact.id)}><Download aria-hidden="true" />Descargar {artifact.kind.toUpperCase()}</button>)}</div>}
    </section>}
    {(intent || document) && <div className="modal-form-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cerrar</button></div>}
  </Modal>;
}
