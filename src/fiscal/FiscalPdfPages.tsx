import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export function FiscalPdfPages({ blob }: { blob: Blob }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const surface = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let active = true;
    let loading: PDFDocumentLoadingTask | undefined;
    setError(""); setReady(false); setPdf(null); setPage(1);
    void Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), blob.arrayBuffer()]).then(async ([engine, data]) => {
      if (!active) return;
      engine.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      loading = engine.getDocument({
        data: new Uint8Array(data),
        useWasm: false, useSystemFonts: true, isOffscreenCanvasSupported: false,
      });
      const parsed = await loading.promise;
      if (active) setPdf(parsed);
    }).catch(() => { if (active) setError("El visor no pudo leer el PDF. Puedes descargar el archivo original."); });
    return () => { active = false; void loading?.destroy(); };
  }, [blob]);

  useEffect(() => {
    if (!pdf || !surface.current) return;
    const canvas = surface.current;
    let active = true;
    let renderTask: RenderTask | undefined;
    setReady(false);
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
    }).catch(() => { if (active) setError("No se pudo mostrar esta página. Puedes abrir o descargar el PDF original."); });
    return () => { active = false; renderTask?.cancel(); };
  }, [pdf, page]);
  return <section aria-label="Vista del PDF del comprobante" aria-busy={!ready && !error} className="local-pdf-pages">
    {error ? <p role="alert">{error}</p> : <>
      {!ready && <p role="status">Preparando vista de impresión…</p>}
      <div className="local-pdf-page"><canvas ref={surface} role="img" aria-label={`Página ${page} del comprobante`} hidden={!ready} /></div>
      {pdf && pdf.numPages > 1 && <nav aria-label="Páginas del comprobante">
        <button className="button button-secondary" disabled={!ready || page === 1} onClick={() => setPage(page - 1)}>Anterior</button>
        <span>Página {page} de {pdf.numPages}</span>
        <button className="button button-secondary" disabled={!ready || page === pdf.numPages} onClick={() => setPage(page + 1)}>Siguiente</button>
      </nav>}
    </>}
  </section>;
}
