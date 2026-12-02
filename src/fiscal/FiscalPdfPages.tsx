import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { openFiscalPdf } from "./fiscalPdfRenderer";

export function FiscalPdfPages({ blob, continuous = false }: { blob: Blob; continuous?: boolean }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setError(""); setPdf(null); setPage(1);
    void openFiscalPdf(blob, controller.signal).then(parsed => {
      if (!controller.signal.aborted) setPdf(parsed);
    }).catch(() => { if (!controller.signal.aborted) setError("El visor no pudo leer el PDF. Puedes guardar el archivo original."); });
    return () => controller.abort();
  }, [blob]);

  return <section aria-label="Vista del PDF del comprobante" aria-busy={!pdf && !error} className="local-pdf-pages">
    {error ? <p role="alert">{error}</p> : !pdf ? <p role="status">Preparando vista de impresión…</p> : <>
      <div className="local-pdf-page">
        {continuous ? Array.from({ length: pdf.numPages }, (_, index) =>
          <PdfPage key={index} pdf={pdf} page={index + 1} lazy={index > 0} />)
          : <PdfPage key={page} pdf={pdf} page={page} />}
      </div>
      {!continuous && pdf.numPages > 1 && <nav aria-label="Páginas del comprobante">
        <button className="button button-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>Página {page} de {pdf.numPages}</span>
        <button className="button button-secondary" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}

function PdfPage({ pdf, page, lazy = false }: { pdf: PDFDocumentProxy; page: number; lazy?: boolean }) {
  const surface = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [visible, setVisible] = useState(!lazy || typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (visible || !container.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: "200px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !surface.current) return;
    const canvas = surface.current;
    let active = true;
    let renderTask: RenderTask | undefined;
    setReady(false); setError(false);
    void pdf.getPage(page).then(async sheet => {
      if (!active) return;
      const dimensions = sheet.getViewport({ scale: 1 });
      const scale = Math.min(2.5, 1400 / dimensions.width, 8000 / dimensions.height,
        Math.sqrt(6_000_000 / (dimensions.width * dimensions.height)));
      const viewport = sheet.getViewport({ scale });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      renderTask = sheet.render({ canvas, viewport, background: "#fff" });
      await renderTask.promise;
      if (active) setReady(true);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; renderTask?.cancel(); };
  }, [pdf, page, visible]);
  return <div ref={container} aria-busy={!ready && !error}>
    {error ? <p role="alert">No se pudo mostrar esta página. Puedes guardar el PDF original.</p>
      : !ready && <p role="status">Preparando página {page}…</p>}
    <canvas ref={surface} role="img" aria-label={`Página ${page} del comprobante`} hidden={!ready} />
  </div>;
}
