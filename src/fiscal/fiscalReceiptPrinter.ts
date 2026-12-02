import { fiscalApi, type FiscalDocument } from "./api";
import { fiscalReceiptPrintHtml } from "./fiscalPdfRenderer";
import { qzBridge, qzFailure, QzPrintSizeError } from "../lib/qz-tray";

export type FiscalReceiptPrinter = {
  branchId: number; paperWidth: 58 | 80; printerName: string | null;
  copies: number; printLanguage: "pixel" | "escpos";
};

export async function loadFiscalReceiptPrinter(document: FiscalDocument, signal?: AbortSignal): Promise<FiscalReceiptPrinter> {
  const settings = await fiscalApi<{
    branch_id: number; paper_width_mm: 58 | 80; printer_name: string | null;
    copies: number; print_language: "pixel" | "escpos";
  }>(`/documents/${encodeURIComponent(document.id)}/receipt-printer`, { cache: "no-store", signal });
  if (!settings || ![58, 80].includes(settings.paper_width_mm) || !Number.isSafeInteger(settings.branch_id)
      || settings.branch_id <= 0 || !Number.isInteger(settings.copies) || settings.copies < 1 || settings.copies > 5
      || !["escpos", "pixel"].includes(settings.print_language)
      || (settings.printer_name !== null && (typeof settings.printer_name !== "string" || !settings.printer_name.trim()))) {
    throw new Error("No se pudo leer la configuración de impresión de esta sucursal.");
  }
  return { branchId: settings.branch_id, printerName: settings.printer_name, paperWidth: settings.paper_width_mm,
    copies: settings.copies, printLanguage: settings.print_language };
}

function browserPrint(html: string, paperWidth: number, signal: AbortSignal, preferredPrinter?: string): Promise<number> {
  signal.throwIfAborted();
  return new Promise<number>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.title = "Impresión del comprobante";
    frame.setAttribute("sandbox", "allow-same-origin allow-modals");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    Object.assign(frame.style, { position: "fixed", top: "0", left: "-10000px", width: `${paperWidth}mm`, height: "1px", border: "0" });
    let active = true;
    const stopWaiting = () => {
      active = false;
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", aborted);
    };
    const fail = (error: unknown) => { stopWaiting(); frame.remove(); reject(error); };
    const aborted = () => fail(signal.reason);
    const timeout = window.setTimeout(() => fail(new Error("El navegador tardó demasiado en preparar la impresión.")), 20_000);
    signal.addEventListener("abort", aborted, { once: true });
    frame.addEventListener("error", () => { if (active) fail(new Error("No se pudo abrir la impresión del comprobante.")); }, { once: true });
    frame.addEventListener("load", async () => {
      if (!active) return;
      try {
        const view = frame.contentWindow;
        const images = frame.contentDocument?.images;
        if (!view || !images?.length) throw new Error("El navegador no pudo preparar el comprobante para imprimir.");
        await Promise.all(Array.from(images, image => image.decode()));
        if (!active) return;
        signal.throwIfAborted();
        if (preferredPrinter) frame.contentDocument!.title = `Comprobante · Impresora: ${preferredPrinter}`;
        stopWaiting();
        // Some platforms return from print() before the system dialog closes.
        const cleanup = window.setTimeout(() => frame.remove(), 300_000);
        view.addEventListener("afterprint", () => { window.clearTimeout(cleanup); frame.remove(); }, { once: true });
        view.focus();
        // print() may wait for the user to close the native dialog.
        const requestedAt = performance.now();
        view.print();
        resolve(requestedAt);
      } catch (error) { fail(error); }
    }, { once: true });
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

export async function printFiscalReceipt(document: FiscalDocument, printer: FiscalReceiptPrinter, pdf: Blob,
    signal: AbortSignal = new AbortController().signal, onNotice?: (message: string) => void, clickedAt = performance.now()) {
  const html = await fiscalReceiptPrintHtml(pdf, printer.paperWidth, signal, printer.printerName !== null);
  signal.throwIfAborted();
  const elapsed = (end: number) => ((end - clickedAt) / 1000).toLocaleString("es-ES", { maximumFractionDigits: 2 });
  async function requestSystemDialog(preferredPrinter?: string) {
    const requestedAt = await browserPrint(html, printer.paperWidth, signal, preferredPrinter);
    onNotice?.(`Diálogo de impresión del sistema solicitado · ${elapsed(requestedAt)} s desde el clic.`);
  }
  if (printer.printerName === null) return requestSystemDialog();
  let sending = false;
  try {
    await qzBridge.dispatch({
      branchId: printer.branchId, orderId: document.order_id, printerName: printer.printerName,
      paperWidth: printer.paperWidth, printLanguage: printer.printLanguage, copies: printer.copies,
      html, jobName: `Comprobante ${document.series}-${String(document.number).padStart(8, "0")}`, signal,
      beforeSend: async () => signal.throwIfAborted(),
      onSending: () => { sending = true; },
    });
  } catch (error) {
    if (sending) throw new Error("La impresora pudo haber recibido el comprobante. Revisa la cola de impresión antes de imprimir otra copia.");
    signal.throwIfAborted();
    if (error instanceof QzPrintSizeError) {
      onNotice?.(`Este ticket supera el tamaño de impresión directa. En el diálogo del sistema, selecciona «${printer.printerName}».`);
      return requestSystemDialog(printer.printerName);
    }
    throw await qzFailure(error);
  }
  onNotice?.(`QZ Tray aceptó el trabajo para «${printer.printerName}» · ${elapsed(performance.now())} s desde el clic.`);
}
