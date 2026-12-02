import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FiscalDocument, fiscalApi } from "./api";
import { loadFiscalReceiptPrinter, printFiscalReceipt, type FiscalReceiptPrinter } from "./fiscalReceiptPrinter";
import { fiscalReceiptPrintHtml } from "./fiscalPdfRenderer";
import { qzBridge, QzPrintSizeError } from "../lib/qz-tray";

vi.mock("./api", () => ({ fiscalApi: vi.fn() }));
vi.mock("./fiscalPdfRenderer", () => ({ fiscalReceiptPrintHtml: vi.fn() }));
vi.mock("../lib/qz-tray", async original => ({
  ...await original<typeof import("../lib/qz-tray")>(),
  qzBridge: { dispatch: vi.fn() }, qzFailure: vi.fn((error) => error),
}));

const documentRow = { id: "fiscal-1", order_id: 12, series: "F001", number: 3 } as FiscalDocument;
const pdf = new Blob(["%PDF-"], { type: "application/pdf" });
const printer: FiscalReceiptPrinter = { branchId: 3, printerName: "Caja", paperWidth: 58, copies: 2, printLanguage: "escpos" };
const html = '<!doctype html><img src="data:image/png;base64,AAAA">';
describe("fiscal receipt printing", () => {
  beforeEach(() => { vi.resetAllMocks(); vi.mocked(fiscalReceiptPrintHtml).mockResolvedValue(html); });
  afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

  it("reads the authorized document's current printer, including the browser-only setting", async () => {
    const signal = new AbortController().signal;
    vi.mocked(fiscalApi).mockResolvedValue({ branch_id: 3, printer_name: null, paper_width_mm: 58, copies: 1, print_language: "pixel" });
    expect(await loadFiscalReceiptPrinter(documentRow, signal)).toEqual({
      branchId: 3, printerName: null, paperWidth: 58, copies: 1, printLanguage: "pixel",
    });
    expect(fiscalApi).toHaveBeenCalledWith("/documents/fiscal-1/receipt-printer", { cache: "no-store", signal });
    vi.mocked(fiscalApi).mockResolvedValue({ branch_id: 3, paper_width_mm: 58 });
    await expect(loadFiscalReceiptPrinter(documentRow)).rejects.toThrow("configuración");
  });

  it("dispatches the reviewed PDF to the selected device with its driver, copies and width", async () => {
    const signal = new AbortController().signal;
    const notice = vi.fn();
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.mocked(qzBridge.dispatch).mockImplementation(async () => {
      expect(notice).not.toHaveBeenCalled();
      now = 3250;
    });
    await printFiscalReceipt(documentRow, printer, pdf, signal, notice, 500);
    expect(notice).toHaveBeenCalledExactlyOnceWith("QZ Tray aceptó el trabajo para «Caja» · 2,75 s desde el clic.");
    expect(fiscalReceiptPrintHtml).toHaveBeenCalledWith(pdf, 58, signal, true);
    expect(qzBridge.dispatch).toHaveBeenCalledOnce();
    expect(qzBridge.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      branchId: 3, orderId: 12, printerName: "Caja", printLanguage: "escpos", paperWidth: 58, copies: 2, html, signal,
    }));
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("does not send again or open another transport after an uncertain spool response", async () => {
    vi.mocked(qzBridge.dispatch).mockImplementation(async options => {
      options.onSending();
      throw new Error("Lost response");
    });
    const notice = vi.fn();
    await expect(printFiscalReceipt(documentRow, printer, pdf, undefined, notice)).rejects.toThrow("pudo haber recibido");
    expect(notice).not.toHaveBeenCalled();
    expect(qzBridge.dispatch).toHaveBeenCalledOnce();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("cancels an in-progress preparation before anything is sent", async () => {
    const life = new AbortController();
    vi.mocked(fiscalReceiptPrintHtml).mockImplementation(async () => { life.abort(); return html; });
    const notice = vi.fn();
    await expect(printFiscalReceipt(documentRow, printer, pdf, life.signal, notice)).rejects.toThrow();
    expect(notice).not.toHaveBeenCalled();
    expect(qzBridge.dispatch).not.toHaveBeenCalled();
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("offers the system dialog only for a known oversized job before QZ submission", async () => {
    vi.mocked(qzBridge.dispatch).mockRejectedValue(new QzPrintSizeError("error", "Too large"));
    const life = new AbortController();
    const notice = vi.fn(() => queueMicrotask(() => life.abort()));
    const append = vi.spyOn(document.body, "appendChild");
    await expect(printFiscalReceipt(documentRow, printer, pdf, life.signal, notice)).rejects.toThrow();
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("«Caja»"));
    expect(append).toHaveBeenCalledWith(expect.any(HTMLIFrameElement));
    expect(qzBridge.dispatch).toHaveBeenCalledOnce();
  });

  it("prints once in the browser after the receipt images are ready, then releases the frame", async () => {
    const notice = vi.fn();
    let now = 500;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const work = printFiscalReceipt(documentRow, { ...printer, printerName: null }, pdf, undefined, notice);
    await Promise.resolve();
    const frame = document.querySelector("iframe")!;
    expect(frame.srcdoc).toBe(html);
    const image = frame.contentDocument!.createElement("img");
    image.decode = vi.fn().mockResolvedValue(undefined);
    frame.contentDocument!.body.appendChild(image);
    const view = frame.contentWindow!;
    now = 900;
    const print = vi.spyOn(view, "print").mockImplementation(() => { now = 45_000; });
    vi.spyOn(view, "focus").mockImplementation(() => {});
    frame.dispatchEvent(new Event("load"));
    await work;
    expect(notice).toHaveBeenCalledExactlyOnceWith("Diálogo de impresión del sistema solicitado · 0,4 s desde el clic.");
    expect(image.decode).toHaveBeenCalledOnce();
    expect(print).toHaveBeenCalledOnce();
    expect(qzBridge.dispatch).not.toHaveBeenCalled();
    view.dispatchEvent(new Event("afterprint"));
    expect(frame.isConnected).toBe(false);
  });
});
