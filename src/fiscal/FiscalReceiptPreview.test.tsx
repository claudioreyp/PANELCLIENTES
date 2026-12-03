import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FiscalReceiptPreview } from "./FiscalReceiptPreview";
import type { FiscalDocument } from "./api";

const mocks = vi.hoisted(() => ({
  printer: vi.fn(), print: vi.fn(), save: vi.fn(), thermal: vi.fn(), original: vi.fn(), pages: vi.fn(), openPdf: vi.fn(), updates: vi.fn(),
}));
vi.mock("./fiscalPdfRenderer", () => ({ openFiscalPdf: mocks.openPdf }));
vi.mock("./fiscalReceiptPrinter", () => ({ loadFiscalReceiptPrinter: mocks.printer, printFiscalReceipt: mocks.print }));
vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  readFiscalThermal: mocks.thermal, readFiscalPdf: mocks.original, downloadFiscalBlob: mocks.save,
}));
vi.mock("./useFiscalDocumentUpdates", async original => ({
  ...await original<typeof import("./useFiscalDocumentUpdates")>(), useFiscalDocumentUpdates: mocks.updates,
}));
vi.mock("./FiscalPdfPages", () => ({
  FiscalPdfPages: (props: { blob: Blob; continuous: boolean }) => {
    mocks.pages(props); return <div role="img" aria-label="Ticket generado" />;
  },
}));
const doc = {
  id: "factura-a", order_id: 40, series: "F901", number: "2", document_type: "01",
  file_name: "emisor-01-F901-00000002", environment: "development", local_status: "accepted",
  provider_status: "ACEPTADO", pos_thermal_available: true, faults: [], notes: [], artifacts: [],
} as unknown as FiscalDocument;
const pending = { ...doc, local_status: "pending", provider_status: "PENDIENTE" };
const pdf = new Blob(["%PDF-1.4 test"], { type: "application/pdf" });
const onUpdate = vi.fn();
const view = (item: FiscalDocument, branchId = 2) => <FiscalReceiptPreview document={item} branchId={branchId} onUpdate={onUpdate} />;
const file = (format: string) => ({ id: format, kind: "pdf", media_type: "application/pdf", format, download_url: "" });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.printer.mockResolvedValue({ branchId: 2, paperWidth: 58 });
  mocks.thermal.mockResolvedValue(pdf);
  mocks.original.mockResolvedValue(pdf);
  mocks.print.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Vista de impresión al registrar la venta", () => {
  it.each([[58, pending], [80, { ...doc, document_type: "03" }]] as const)(
    "aplica el papel de %i mm y comparte el PDF entre la vista, la impresora y Guardar", async (paperWidth, target) => {
      const printer = { branchId: 2, paperWidth };
      mocks.printer.mockResolvedValue(printer);
      render(view(target));
      expect(await screen.findByRole("img", { name: "Ticket generado" })).toBeVisible();
      expect(screen.queryByText(/Pendiente de respuesta|Aceptado/)).toBeNull();
      expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["Imprimir", "Guardar"]);
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(mocks.pages).toHaveBeenCalledWith({ blob: pdf, continuous: true });
      expect(mocks.print).not.toHaveBeenCalled();
      expect(mocks.save).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Imprimir" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
      expect(mocks.print).toHaveBeenCalledWith(target, printer, pdf, expect.any(AbortSignal), expect.any(Function), expect.any(Number));
      fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
      expect(mocks.save).toHaveBeenCalledWith(pdf, `emisor-01-F901-00000002-DESARROLLO-ticket${paperWidth}mm.pdf`);
      expect(mocks.thermal).toHaveBeenCalledExactlyOnceWith(target, paperWidth, expect.any(AbortSignal));
      expect(mocks.original).not.toHaveBeenCalled();
    });

  it("espera evidencia, muestra el PDF al llegar y conserva el archivo durante las actualizaciones", async () => {
    const waiting = { ...pending, pos_thermal_available: false };
    const modal = render(view(waiting));
    await waitFor(() => expect(mocks.updates).toHaveBeenCalledWith(waiting, onUpdate, true, 58));
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
    expect(mocks.thermal).not.toHaveBeenCalled();
    modal.rerender(view(pending));
    await screen.findByRole("img");
    modal.rerender(view({ ...doc, version: 10, artifacts: [file("ticket58mm")] }));
    expect(screen.getByRole("img")).toBeVisible();
    expect(mocks.thermal).toHaveBeenCalledTimes(1);
    expect(mocks.printer).toHaveBeenCalledTimes(1);
    expect(mocks.original).not.toHaveBeenCalled();
    modal.rerender(view({ ...doc, local_status: "rejected", faults: [{ message: "Documento rechazado por el proveedor." }] }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Consulta «Estado y archivos fiscales»");
    expect(screen.queryByText("Documento rechazado por el proveedor.")).toBeNull();
  });

  it("muestra el origen y usa el mismo PDF aceptado para vista, impresión y descarga si falla el ticket POS", async () => {
    mocks.thermal.mockRejectedValue(new Error("No se pudo verificar el ticket."));
    const originalPdf = new Blob(["%PDF-1.4 original"], { type: "application/pdf" });
    mocks.original.mockResolvedValue(originalPdf);
    const target = { ...doc, artifacts: [file("A4"), file("ticket80mm"), file("ticket58mm")] };
    render(view(target));
    expect(await screen.findByText("PDF de APISUNAT · 58 mm")).toBeVisible();
    expect(mocks.pages).toHaveBeenCalledWith({ blob: originalPdf, continuous: true });
    fireEvent.click(screen.getByRole("button", { name: "Imprimir" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    expect(mocks.print.mock.calls[0][2]).toBe(originalPdf);
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(mocks.save.mock.calls[0][0]).toBe(originalPdf);
    expect(mocks.original).toHaveBeenCalledExactlyOnceWith(target, "ticket58mm", expect.any(AbortSignal));
  });

  it("descarta un comprobante de otra sucursal antes de cargar archivos o impresoras", () => {
    render(view({ ...doc, snapshot: { issuer: { branch_id: 6 } } as FiscalDocument["snapshot"] }, 1));
    expect(screen.getByRole("alert")).toHaveTextContent("otra sucursal");
    expect(mocks.printer).not.toHaveBeenCalled();
    expect(mocks.thermal).not.toHaveBeenCalled();
  });

  it("permite reintentar la vista antes de imprimir y cancela una respuesta del documento anterior", async () => {
    let resolveOld!: (pdf: Blob) => void;
    mocks.thermal.mockRejectedValueOnce(new Error("Sin conexión")).mockImplementationOnce(() =>
      new Promise<Blob>(resolve => { resolveOld = resolve; }));
    const modal = render(view(doc));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sin conexión");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar vista previa" }));
    const oldSignal = mocks.thermal.mock.calls[1][2] as AbortSignal;
    mocks.printer.mockResolvedValue({ branchId: 8, paperWidth: 58 });
    modal.rerender(view({ ...doc, id: "boleta-b", order_id: 41 }, 8));
    expect(oldSignal.aborted).toBe(true);
    await act(async () => resolveOld(pdf));
    await screen.findByRole("img");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("bloquea los clics repetidos mientras la impresora atiende el primer envío", async () => {
    let finish!: () => void;
    mocks.print.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const modal = render(view(doc));
    await screen.findByRole("img");
    const button = screen.getByRole("button", { name: "Imprimir" });
    fireEvent.click(button); fireEvent.click(button);
    expect(mocks.print).toHaveBeenCalledTimes(1);
    const signal = mocks.print.mock.calls[0][3] as AbortSignal;
    modal.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => finish());
  });

  it("avisa de la impresión con el sistema sin añadir acciones y limpia el aviso al guardar", async () => {
    const message = "En el diálogo de impresión selecciona Caja.";
    mocks.print.mockImplementation(async (_doc, _printer, _blob, _signal, notice) => notice(message));
    render(view(doc));
    await screen.findByRole("img");
    fireEvent.click(screen.getByRole("button", { name: "Imprimir" }));
    expect(await screen.findByRole("status")).toHaveTextContent(message);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Guardar" }));
    expect(screen.queryByText(message)).toBeNull();
    expect(mocks.print).toHaveBeenCalledTimes(1);
  });

  it("muestra todas las páginas de un ticket largo al desplazarse sin añadir acciones", async () => {
    const { FiscalPdfPages } = await vi.importActual<typeof import("./FiscalPdfPages")>("./FiscalPdfPages");
    const sheet = {
      getViewport: () => ({ width: 200, height: 300 }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    };
    mocks.openPdf.mockResolvedValue({ numPages: 2, getPage: vi.fn().mockResolvedValue(sheet) });
    render(<FiscalPdfPages blob={pdf} continuous />);
    expect(await screen.findByRole("img", { name: "Página 2 del comprobante" })).toBeVisible();
    expect(screen.getByRole("img", { name: "Página 1 del comprobante" })).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
