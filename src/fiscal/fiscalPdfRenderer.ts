import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

/** The caller owns the PDF for the lifetime of the signal, including its worker. */
export async function openFiscalPdf(blob: Blob, signal: AbortSignal) {
  const [engine, data] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), blob.arrayBuffer()]);
  signal.throwIfAborted();
  engine.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const loading = engine.getDocument({
    data: new Uint8Array(data),
    useWasm: false, useSystemFonts: true, isOffscreenCanvasSupported: false,
  });
  const destroy = () => { void loading.destroy().catch(() => {}); };
  signal.addEventListener("abort", destroy, { once: true });
  try {
    const pdf = await loading.promise;
    signal.throwIfAborted();
    return pdf;
  } catch (error) {
    signal.removeEventListener("abort", destroy);
    if (!signal.aborted) destroy();
    throw error;
  }
}

/** QZ signs self-contained thermal HTML. Draw the reviewed PDF (including its QR)
 * at the print head's resolution instead of reconstructing it from the order. */
export async function fiscalReceiptPrintHtml(blob: Blob, paperWidth: 58 | 80, signal: AbortSignal, forQz = false) {
  const pdfLife = new AbortController();
  const abort = () => pdfLife.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const pdf = await openFiscalPdf(blob, pdfLife.signal);
    const rasterWidth = paperWidth === 58 ? 384 : 576;
    const images: string[] = [];
    let totalHeight = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: rasterWidth / base.width });
      const pageHeight = Math.ceil(viewport.height);
      if (!Number.isSafeInteger(pageHeight) || pageHeight <= 0) throw new Error("El PDF tiene un tamaño de página inválido.");
      // Long rolls can exceed a browser's maximum canvas height. Render sequential
      // strips at full resolution so the bottom of the receipt and QR stay intact.
      const canvas = document.createElement("canvas");
      canvas.width = rasterWidth;
      try {
        for (let top = 0; top < pageHeight; top += 4096) {
          signal.throwIfAborted();
          canvas.height = Math.min(4096, pageHeight - top);
          await page.render({ canvas, viewport, transform: [1, 0, 0, 1, 0, -top], background: "#fff" }).promise;
          const png = forQz ? await thermalPng(canvas) : canvas.toDataURL("image/png");
          if (!png.startsWith("data:image/png;base64,")) throw new Error("No se pudo preparar la página del comprobante.");
          images.push(`<img src="${png}" width="${rasterWidth}" height="${canvas.height}" alt="">`);
        }
        totalHeight += pageHeight;
      } finally {
        canvas.width = 0;
        page.cleanup();
      }
    }
    const heightMm = Math.ceil(totalHeight * paperWidth / rasterWidth * 100) / 100;
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Comprobante</title><style>
@page{size:${paperWidth}mm ${heightMm}mm;margin:0}
html,body{margin:0;padding:0;background:white}.thermal-document{width:${paperWidth}mm;max-width:100%;margin:0}
img{display:block;width:100%;height:auto}
</style></head><body><main class="thermal-document">${images.join("")}</main></body></html>`;
  } finally {
    signal.removeEventListener("abort", abort);
    pdfLife.abort();
  }
}

// Browser canvas PNGs carry four 8-bit channels. Thermal heads only need grayscale.
// Encode two 4-bit samples per byte to fit long receipts into QZ's signed envelope.
async function thermalPng(canvas: HTMLCanvasElement) {
  if (typeof CompressionStream === "undefined") return canvas.toDataURL("image/png");
  const { width, height } = canvas;
  const pixels = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
  const stride = Math.ceil(width / 2) + 1; // zero leading byte means no PNG row filter
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (width * y + x) * 4;
      const gray = Math.round((pixels[offset] * 0.299 + pixels[offset + 1] * 0.587 + pixels[offset + 2] * 0.114) / 17);
      rows[y * stride + 1 + (x >> 1)] |= x % 2 ? gray : gray << 4;
    }
  }
  const header = new Uint8Array(13);
  const dimensions = new DataView(header.buffer);
  dimensions.setUint32(0, width);
  dimensions.setUint32(4, height);
  header[8] = 4; // grayscale, no palette, no interlace
  const compressed = new Uint8Array(await new Response(
    new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate")),
  ).arrayBuffer());
  const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array())], { type: "image/png" });
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("No se pudo preparar la imagen térmica."));
    reader.readAsDataURL(png);
  });
}

function pngChunk(type: string, bytes: Uint8Array) {
  const chunk = new Uint8Array(12 + bytes.length);
  const fields = new DataView(chunk.buffer);
  fields.setUint32(0, bytes.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(bytes, 8);
  let crc = -1;
  for (const byte of chunk.subarray(4, 8 + bytes.length)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  fields.setUint32(8 + bytes.length, ~crc);
  return chunk;
}
