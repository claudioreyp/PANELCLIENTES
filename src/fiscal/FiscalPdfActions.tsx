import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, Printer } from "lucide-react";
import { fiscalFileSuffix, downloadFiscalBlob, hasVerifiedPendingTicket, readFiscalPdf, readFiscalThermal, type FiscalDocument } from "./api";
import { FiscalPdfPages } from "./FiscalPdfPages";
import { hasPosTicket } from "./useFiscalDocumentUpdates";
import "./fiscal-print.css";

const formatLabels: Record<string, string> = { A4: "Hoja A4", A5: "Hoja A5", ticket58mm: "Ticket de 58 mm", ticket80mm: "Ticket de 80 mm" };
type Props = { document: FiscalDocument; disabled: boolean; preloadTicket?: boolean; openTicket80?: boolean; onDownload: (id: string) => void };
type Artifact = FiscalDocument["artifacts"][number];
type Presentation = "original" | "pos";
type Source = { presentation: "original"; artifact: Artifact } | { presentation: "pos"; width: 58 | 80 };

export function FiscalPdfActions(props: Props) {
  if (props.document.local_status !== "accepted" && !hasVerifiedPendingTicket(props.document)) return null;
  return <PrintPanel key={`${props.document.environment}:${props.document.order_id}:${props.document.id}`} {...props} />;
}

function PrintPanel({ document, disabled, preloadTicket, openTicket80, onDownload }: Props) {
  const pending = hasVerifiedPendingTicket(document);
  const files = pending ? [] : document.artifacts.filter(file => file.kind === "pdf" && file.media_type === "application/pdf");
  const thermal = hasPosTicket(document);
  const [preference, setPreference] = useState<Presentation | null>(null);
  const [format, setFormat] = useState("ticket80mm");
  const [width, setWidth] = useState<58 | 80>(pending || openTicket80 ? 80 : document.pos_thermal_width_mm === 58 ? 58 : 80);
  const [preview, setPreview] = useState(Boolean(openTicket80));
  const presentation = thermal && (preference !== "original" || !files.length) ? "pos" : "original";
  const artifact = files.find(item => item.format === format) ?? files[0];

  if (!thermal && !artifact) return null;
  function changePresentation(value: Presentation, show = false) {
    setPreference(value); setPreview(show);
  }
  const source: Source = presentation === "pos" ? { presentation, width } : { presentation, artifact };
  const originalLabel = document.environment === "mock" ? "PDF original de práctica" : "PDF original de APISUNAT";
  return <section className="local-receipt-output" aria-label="Impresión del comprobante">
    <div className="fiscal-pdf-selectors">
      {thermal && files.length > 0 ? <label>Presentación<select value={presentation} onChange={event => changePresentation(event.target.value as Presentation)}>
        <option value="pos">Ticket del POS</option><option value="original">{originalLabel}</option>
      </select></label> : <p className="fiscal-original-only">{thermal ? "Ticket del POS" : originalLabel}</p>}
      <label>Formato de impresión
        {presentation === "pos" ? <select value={width} onChange={event => { setWidth(event.target.value === "58" ? 58 : 80); setPreview(false); }}>
          {!pending && <option value={58}>Ticket de 58 mm</option>}<option value={80}>Ticket de 80 mm</option>
        </select> : <select value={artifact.format} onChange={event => { setFormat(event.target.value); setPreview(false); }}>
          {files.map(file => <option key={file.id} value={file.format}>{formatLabels[file.format] || file.format}</option>)}
        </select>}
      </label>
    </div>
    <PdfOutput key={source.presentation === "pos" ? `pos-${source.width}` : `original-${source.artifact.id}`} document={document} source={source} disabled={disabled} preloadTicket={preloadTicket}
      preview={preview} showPreview={() => {
        setPreference(presentation);
        if (presentation === "original") setFormat(artifact.format);
        setPreview(true);
      }} onDownload={onDownload}
      openOriginal={presentation === "pos" && files.length ? () => changePresentation("original", true) : undefined} />
  </section>;
}

function PdfOutput({ document, source, disabled, preview, showPreview, preloadTicket, onDownload, openOriginal }: Props & {
  source: Source; preview: boolean; showPreview: () => void; openOriginal?: () => void;
}) {
  type PdfFile = { blob: Blob; url: string };
  const [file, setFile] = useState<PdfFile | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const cached = useRef<PdfFile | null>(null);
  const pending = useRef<{ controller: AbortController; promise: Promise<PdfFile | null> } | null>(null);
  const downloading = useRef(false);
  const requested = useRef(false);
  const preloadStarted = useRef(false);
  const width = source.presentation === "pos" ? source.width : null;
  const originalId = source.presentation === "original" ? source.artifact.id : "";

  const loadPdf = useCallback((background = false): Promise<PdfFile | null> => {
    if (cached.current) return Promise.resolve(cached.current);
    if (!background) { requested.current = true; setError(""); setLoading(true); }
    if (pending.current) return pending.current.promise;
    const controller = new AbortController();
    const request = width ? readFiscalThermal(document, width, controller.signal) : readFiscalPdf(document, originalId, controller.signal);
    const promise = request.then(blob => {
      if (controller.signal.aborted) return null;
      const result = { blob, url: URL.createObjectURL(blob) };
      cached.current = result; setFile(result);
      return result;
    }).catch(cause => {
      if (!controller.signal.aborted && requested.current) setError(cause instanceof Error ? cause.message : "No se pudo abrir el PDF del comprobante.");
      return null;
    }).finally(() => {
      if (!controller.signal.aborted) { pending.current = null; requested.current = false; setLoading(false); }
    });
    pending.current = { controller, promise };
    return promise;
  }, [document, width, originalId]);

  useEffect(() => () => {
    pending.current?.controller.abort();
    pending.current = null;
    preloadStarted.current = false;
    if (cached.current) URL.revokeObjectURL(cached.current.url);
    cached.current = null;
  }, []);
  useEffect(() => {
    if (!preloadTicket || !width || preloadStarted.current) return;
    preloadStarted.current = true;
    void loadPdf(true);
  }, [preloadTicket, width, loadPdf]);
  useEffect(() => { if (preview) void loadPdf(); }, [preview, loadPdf]);

  async function download() {
    if (source.presentation === "original" && !cached.current && !pending.current) { onDownload(source.artifact.id); return; }
    if (downloading.current) return;
    downloading.current = true;
    try {
      const result = await loadPdf();
      if (!result || result !== cached.current) return;
      const environment = fiscalFileSuffix(document.environment);
      const format = source.presentation === "pos" ? `POS-${source.width}mm` : source.artifact.format;
      downloadFiscalBlob(result.blob, `${document.file_name || document.id}${environment}-${format}.pdf`);
    } finally { downloading.current = false; }
  }
  return <>
    <div className="local-fiscal-result-actions">
      <button type="button" className="button button-primary" disabled={disabled || loading} onClick={() => { showPreview(); void loadPdf(); }}><Printer aria-hidden="true" />Vista de impresión</button>
      <button type="button" className="button button-secondary" disabled={disabled || loading} onClick={() => void download()}><Download aria-hidden="true" />{source.presentation === "pos" ? `Descargar ticket de ${source.width} mm` : `Descargar PDF ${source.artifact.format}`}</button>
    </div>
    {error && <div role="alert" className="fiscal-print-error"><p>{error}</p>{openOriginal && <button type="button" className="button button-secondary" onClick={openOriginal}>Ver PDF original</button>}</div>}
    {loading && <p role="status">Abriendo PDF…</p>}
    {preview && file && <div className="local-pdf-view" data-format={source.presentation === "pos" ? `ticket${source.width}mm` : source.artifact.format}>
      <FiscalPdfPages blob={file.blob} />
      <a className="button button-secondary" href={file.url} target="_blank" rel="noopener noreferrer"><ExternalLink size={17} />Abrir PDF para imprimir</a>
    </div>}
  </>;
}
