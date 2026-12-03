import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Printer } from "lucide-react";
import {
  downloadFiscalBlob, environmentLabel, fiscalFileSuffix, fiscalOriginalPdfLabel, fiscalProviderMessage, fiscalStatusLabel, fiscalTypeLabel,
  readFiscalPdf, readFiscalThermal, type FiscalDocument,
} from "./api";
import { FiscalPdfPages } from "./FiscalPdfPages";
import { loadFiscalReceiptPrinter, printFiscalReceipt, type FiscalReceiptPrinter } from "./fiscalReceiptPrinter";
import { awaitsFiscalReview, hasPosTicket, useFiscalDocumentUpdates } from "./useFiscalDocumentUpdates";
import "./fiscal-print.css";
import "./fiscal-receipt-preview.css";

type Props = {
  document: FiscalDocument;
  branchId: number | string;
  confirmedAt?: number | null;
  onUpdate: (document: FiscalDocument) => void;
};

export function FiscalReceiptPreview(props: Props) {
  const { document: doc, branchId } = props;
  const issuerBranch = doc.snapshot?.issuer?.branch_id;
  if (issuerBranch != null && String(issuerBranch) !== String(branchId)) {
    return <p role="alert">El comprobante corresponde a otra sucursal.</p>;
  }
  return <ScopedReceipt key={`${branchId}:${doc.environment}:${doc.order_id}:${doc.id}`} {...props} />;
}

function ScopedReceipt({ document: doc, branchId, onUpdate, confirmedAt }: Props) {
  const firstDocument = useRef(doc);
  const [printer, setPrinter] = useState<FiscalReceiptPrinter | null>(null);
  const [settingsError, setSettingsError] = useState("");
  const closed = ["rejected", "failed", "exception"].includes(doc.local_status);
  useFiscalDocumentUpdates(doc, onUpdate, true, printer?.paperWidth);
  useEffect(() => {
    if (closed) return;
    const controller = new AbortController();
    void loadFiscalReceiptPrinter(firstDocument.current, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (String(result.branchId) !== String(branchId)) throw new Error("La configuración de impresión corresponde a otra sucursal.");
      setPrinter(result); setSettingsError("");
    }).catch(cause => {
      if (!controller.signal.aborted) setSettingsError(messageOf(cause, "No se pudo cargar la configuración de impresión."));
    });
    return () => controller.abort();
  }, [closed, branchId]);

  const thermal = hasPosTicket(doc);
  const format = `ticket${printer?.paperWidth}mm`;
  const original = doc.local_status === "accepted" && doc.artifacts.find(
    file => file.kind === "pdf" && file.media_type === "application/pdf" && file.format === format);
  const source = thermal ? "thermal" : original ? original.id : null;
  const waitingForPaper = printer && doc.local_status === "accepted" && !source
    && doc.artifacts.some(file => file.kind === "pdf" && file.media_type === "application/pdf");
  const label = fiscalTypeLabel(doc.document_type);
  return <section aria-label="Vista previa del comprobante" className="fiscal-receipt-preview">
    <div className="fiscal-receipt-heading">
      <strong>{label} {doc.series}-{String(doc.number).padStart(8, "0")}</strong>
      <span>{environmentLabel(doc.environment)} · Estado fiscal: {fiscalStatusLabel(doc.local_status)}</span>
    </div>
    {(doc.environment === "mock" || doc.environment === "development") && <small>Comprobante de prueba sin validez tributaria.</small>}
    {doc.faults?.length > 0 && <ul className="local-fiscal-error" role="alert">{doc.faults.map((fault, i) => <li key={i}>{fiscalProviderMessage(fault)}</li>)}</ul>}
    {doc.notes?.length > 0 && <ul>{doc.notes.map((note, i) => <li key={i}>{fiscalProviderMessage(note, "El comprobante tiene una observación.")}</li>)}</ul>}
    {printer && source && !closed ? <PrintableFile key={`${printer.paperWidth}:${source}`} doc={doc} printer={printer}
      thermal={thermal} originalId={original ? original.id : undefined} confirmedAt={confirmedAt} /> : <>
      {settingsError && !closed ? <p role="alert">{settingsError} Vuelve a abrir el comprobante para reintentar.</p>
        : <p role="status">{closed ? "El ticket no está disponible para este comprobante."
          : awaitsFiscalReview(doc) ? "El estado del comprobante se actualiza automáticamente."
          : waitingForPaper ? "El ticket en el papel configurado aún no está disponible. Puedes guardar el PDF disponible desde «Estado y archivos fiscales» del pedido."
          : "Preparando el ticket…"}</p>}
      <ReceiptButtons disabled />
    </>}
  </section>;
}

function messageOf(cause: unknown, fallback: string) {
  if (typeof cause === "string" && cause.trim()) return cause;
  if (cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string") return cause.message;
  return fallback;
}

type ReceiptFile = { blob: Blob; original: boolean };

function PrintableFile({ doc, printer, thermal, originalId, confirmedAt }: {
  doc: FiscalDocument; printer: FiscalReceiptPrinter; thermal: boolean; originalId?: string; confirmedAt?: number | null;
}) {
  const current = useRef({ doc, originalId });
  const controller = useRef<AbortController | null>(null);
  const requestStarted = useRef(false);
  const acting = useRef(false);
  const [file, setFile] = useState<ReceiptFile | null>(null);
  const [error, setError] = useState("");
  const [printNotice, setPrintNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [readySeconds, setReadySeconds] = useState<number | null>(null);
  const width = printer.paperWidth;
  useLayoutEffect(() => { current.current = { doc, originalId }; }, [doc, originalId]);
  useLayoutEffect(() => {
    const life = new AbortController();
    controller.current = life;
    return () => { life.abort(); requestStarted.current = false; controller.current = null; };
  }, []);

  const getFile = useCallback(async () => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || requestStarted.current) return;
    requestStarted.current = true;
    const { doc: target } = current.current;
    const getPdf = async () => {
      if (thermal) {
        try { return { blob: await readFiscalThermal(target, width, signal), original: false }; }
        catch (cause) { if (signal.aborted || !current.current.originalId) throw cause; }
      }
      const latest = current.current;
      if (!latest.originalId) throw new Error("El ticket aún no está disponible.");
      return { blob: await readFiscalPdf(latest.doc, latest.originalId, signal), original: true };
    };
    setError("");
    try {
      const result = await getPdf();
      if (!signal.aborted) setFile(result);
    } catch (cause) {
      if (signal.aborted) return;
      requestStarted.current = false;
      setError(messageOf(cause, "No se pudo abrir el ticket."));
    }
  }, [thermal, width]);
  // Each mounted file belongs to a single document and paper size. New evidence may
  // supply the original PDF after a failed thermal read without invalidating a ready file.
  useEffect(() => { void getFile(); }, [getFile, originalId]);
  useLayoutEffect(() => {
    if (!file || confirmedAt == null) return;
    const frame = requestAnimationFrame(() => setReadySeconds((performance.now() - confirmedAt) / 1000));
    return () => cancelAnimationFrame(frame);
  }, [file, confirmedAt]);

  async function perform(action: "print" | "save") {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || acting.current || !file) return;
    const clickedAt = performance.now();
    acting.current = true; setBusy(true); setError(""); setPrintNotice("");
    try {
      if (action === "print") await printFiscalReceipt(doc, printer, file.blob, signal, message => {
        if (!signal.aborted) setPrintNotice(message);
      }, clickedAt);
      else downloadFiscalBlob(file.blob, `${doc.file_name || doc.id}${fiscalFileSuffix(doc.environment)}-ticket${width}mm.pdf`);
    } catch (cause) {
      if (!signal.aborted) {
        setPrintNotice("");
        setError(messageOf(cause, action === "print" ? "No se pudo imprimir el ticket." : "No se pudo guardar el ticket."));
      }
    } finally {
      acting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return <>
    {file?.original && <p>{fiscalOriginalPdfLabel(doc.environment)} · {width} mm</p>}
    {file ? <div className="local-pdf-view" data-format={`ticket${width}mm`}><FiscalPdfPages blob={file.blob} continuous /></div>
      : !error && <p role="status">Preparando el ticket…</p>}
    {printNotice && <p role="status">{printNotice}</p>}
    {file && <small>Listo para imprimir{readySeconds !== null && ` · ${readySeconds.toLocaleString("es-ES", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`}</small>}
    {error && <p role="alert">{error}</p>}
    {error && !file && <button type="button" className="button button-secondary" onClick={() => void getFile()}>Reintentar vista previa</button>}
    <ReceiptButtons disabled={busy || !file} onPrint={() => void perform("print")} onSave={() => void perform("save")} />
  </>;
}

function ReceiptButtons({ disabled, onPrint, onSave }: { disabled: boolean; onPrint?: () => void; onSave?: () => void }) {
  return <div className="fiscal-receipt-buttons">
    <button type="button" className="button button-primary" disabled={disabled} onClick={onPrint}><Printer size={18} />Imprimir</button>
    <button type="button" className="button button-secondary" disabled={disabled} onClick={onSave}><Download size={18} />Guardar</button>
  </div>;
}
