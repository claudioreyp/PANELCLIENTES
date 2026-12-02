import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FiscalPdfActions } from "./FiscalPdfActions";
import { FiscalTicketSample } from "./FiscalTicketSample";
import type { FiscalDocument } from "./api";

const mocks = vi.hoisted(() => ({ thermal: vi.fn(), original: vi.fn(), download: vi.fn(), sample: vi.fn() }));
vi.mock("./api", async original => ({
  ...await original<typeof import("./api")>(),
  readFiscalThermal: mocks.thermal, readFiscalPdf: mocks.original, downloadFiscalBlob: mocks.download, readThermalSample: mocks.sample,
}));
vi.mock("./FiscalPdfPages", () => ({ FiscalPdfPages: () => <div role="img" aria-label="Página del PDF" /> }));
const doc = {
  id: "ticket-1", local_status: "accepted", document_type: "03", environment: "development", file_name: "00000000000-03-B001-00000001",
  provider_status: "ACEPTADO", pos_thermal_available: true, pos_thermal_width_mm: 58,
  artifacts: ["A4", "ticket80mm"].map(format => ({ id: format, format, kind: "pdf", media_type: "application/pdf" })),
} as FiscalDocument;
const blob = new Blob(["%PDF-1.7"], { type: "application/pdf" });
const sample = { kind: "boleta" as const, width: 58 as const, logoDataUrl: null, footer: "", subtitle: "Muestra" };

beforeEach(() => {
  mocks.thermal.mockReset().mockResolvedValue(blob);
  mocks.original.mockReset().mockResolvedValue(blob);
  mocks.sample.mockReset().mockResolvedValue(blob);
  mocks.download.mockReset();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:http://localhost/fiscal-test"); static revokeObjectURL = vi.fn();
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Impresión fiscal en el POS", () => {
  it.each([false, true])("mide el clic en la vista con precarga del ancho elegido %s", async preloadTicket => {
    vi.useFakeTimers();
    mocks.thermal.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(blob), 800)));
    try {
      render(<FiscalPdfActions document={doc} disabled={false} preloadTicket={preloadTicket} onDownload={vi.fn()} />);
      const open = screen.getByRole("button", { name: "Vista de impresión" });
      expect(open).toBeEnabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(screen.queryByRole("link", { name: "Abrir PDF para imprimir" })).toBeNull();
      expect(mocks.thermal).toHaveBeenCalledTimes(preloadTicket ? 1 : 0);
      await act(async () => { fireEvent.click(open); });
      if (!preloadTicket) {
        await act(async () => { await vi.advanceTimersByTimeAsync(799); });
        expect(screen.queryByRole("link", { name: "Abrir PDF para imprimir" })).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      }
      expect(screen.getByRole("link", { name: "Abrir PDF para imprimir" })).toBeVisible();
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Descargar ticket de 58 mm" })); });
      expect(mocks.download).toHaveBeenCalledWith(blob, expect.stringMatching(/POS-58mm.pdf$/));
      expect(mocks.thermal).toHaveBeenCalledTimes(1);
      expect(mocks.original).not.toHaveBeenCalled();
    } finally { cleanup(); vi.useRealTimers(); }
  });
  it("comparte la precarga en curso con el clic y descarta el ancho anterior", async () => {
    let finishOld!: (file: Blob) => void, finishNew!: (file: Blob) => void;
    mocks.thermal.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
    const rendered = render(<FiscalPdfActions document={doc} disabled={false} preloadTicket onDownload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    expect(mocks.thermal).toHaveBeenCalledTimes(1);
    const signal = mocks.thermal.mock.calls[0][2];
    fireEvent.change(screen.getByLabelText("Formato de impresión"), { target: { value: "80" } });
    expect(signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    expect(mocks.thermal.mock.calls.map(([, width]) => width)).toEqual([58, 80]);
    await act(async () => { finishOld(blob); });
    expect(screen.queryByRole("link", { name: "Abrir PDF para imprimir" })).toBeNull();
    await act(async () => { finishNew(blob); });
    expect(screen.getByRole("link", { name: "Abrir PDF para imprimir" })).toBeVisible();
    rendered.unmount(); expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });
  it("permite reintentar un fallo de precarga al abrir el ticket", async () => {
    mocks.thermal.mockRejectedValueOnce(new Error("Conexión interrumpida"));
    await act(async () => { render(<FiscalPdfActions document={doc} disabled={false} preloadTicket onDownload={vi.fn()} />); });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    expect(await screen.findByRole("link", { name: "Abrir PDF para imprimir" })).toBeVisible();
    expect(mocks.thermal).toHaveBeenCalledTimes(2);
  });
  it("reutiliza el PDF original abierto únicamente para ese formato", async () => {
    const onDownload = vi.fn();
    render(<FiscalPdfActions document={{ ...doc, pos_thermal_available: false }} disabled={false} onDownload={onDownload} />);
    expect(mocks.original).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    await screen.findByRole("link", { name: "Abrir PDF para imprimir" });
    fireEvent.click(screen.getByRole("button", { name: "Descargar PDF ticket80mm" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(blob, expect.stringMatching(/-DESARROLLO-ticket80mm\.pdf$/)));
    expect(mocks.original).toHaveBeenCalledTimes(1);
    expect(onDownload).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Formato de impresión"), { target: { value: "A4" } });
    fireEvent.click(screen.getByRole("button", { name: "Descargar PDF A4" }));
    expect(onDownload).toHaveBeenCalledWith("A4");
  });
  it.each(["development", "production"])("keeps the frozen width and downloads the correct environment file in %s", async environment => {
    const printDocument = { ...doc, environment };
    const nativePrint = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<FiscalPdfActions document={printDocument} disabled={false} onDownload={vi.fn()} />);
    expect(screen.getByLabelText("Presentación")).toHaveValue("pos");
    const width = screen.getByLabelText("Formato de impresión");
    expect(width).toHaveValue("58");
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    expect(await screen.findByRole("link", { name: "Abrir PDF para imprimir" })).toHaveAttribute("href", "blob:http://localhost/fiscal-test");
    fireEvent.click(screen.getByRole("button", { name: "Descargar ticket de 58 mm" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(blob, printDocument.file_name + (environment === "development" ? "-DESARROLLO" : "") + "-POS-58mm.pdf"));
    expect(mocks.thermal).toHaveBeenCalledTimes(1);
    fireEvent.change(width, { target: { value: "80" } });
    expect(screen.queryByRole("link", { name: "Abrir PDF para imprimir" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Descargar ticket de 80 mm" }));
    await waitFor(() => expect(mocks.thermal).toHaveBeenCalledWith(printDocument, 80, expect.any(AbortSignal)));
    expect(mocks.original).not.toHaveBeenCalled();
    expect(nativePrint).not.toHaveBeenCalled();
    nativePrint.mockRestore();
  });

  it("offers the independent original when the POS ticket fails its integrity check", async () => {
    mocks.thermal.mockRejectedValueOnce(new Error("No se pudo verificar el QR."));
    const onDownload = vi.fn();
    render(<FiscalPdfActions document={doc} disabled={false} onDownload={onDownload} />);
    fireEvent.click(screen.getByRole("button", { name: "Vista de impresión" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo verificar el QR.");
    fireEvent.click(screen.getByRole("button", { name: "Ver PDF original" }));
    expect(await screen.findByRole("img", { name: "Página del PDF" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Formato de impresión"), { target: { value: "A4" } });
    fireEvent.click(screen.getByRole("button", { name: "Descargar PDF A4" }));
    expect(onDownload).toHaveBeenCalledWith("A4");
    expect(mocks.thermal).toHaveBeenCalledTimes(1);
  });

  it.each([{ document_type: "07" }, { document_type: "08" }, { pos_thermal_available: false }, { pos_thermal_available: undefined }])(
    "keeps the original alone for an ineligible or historical document (%j)", override => {
      render(<FiscalPdfActions document={{ ...doc, ...override }} disabled={false} onDownload={vi.fn()} />);
      expect(screen.queryByLabelText("Presentación")).toBeNull();
      expect(screen.getByText("PDF original de APISUNAT")).toBeVisible();
      expect(screen.getByRole("button", { name: "Descargar PDF ticket80mm" })).toBeEnabled();
      expect(mocks.thermal).not.toHaveBeenCalled();
    },
  );

  it("cancels a late preview and download if the document is closed", async () => {
    let finish!: (file: Blob) => void;
    mocks.thermal.mockReturnValueOnce(new Promise<Blob>(res => { finish = res; }));
    const view = render(<FiscalPdfActions document={doc} disabled={false} onDownload={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Descargar ticket de 58 mm" }));
    view.unmount();
    expect(mocks.thermal.mock.calls[0][2].aborted).toBe(true);
    finish(blob); await Promise.resolve();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("renders only the latest editor draft and cancels outstanding responses", async () => {
    mocks.sample.mockImplementationOnce(() => new Promise<Blob>(() => {}));
    const view = render(<FiscalTicketSample {...sample} />);
    await waitFor(() => expect(mocks.sample).toHaveBeenCalledTimes(1));
    view.rerender(<FiscalTicketSample {...sample} kind="factura" width={80} logoDataUrl="data:image/png;base64,dGVzdA==" footer="Gracias" subtitle="Atención en salón" />);
    expect(mocks.sample.mock.calls[0][1].aborted).toBe(true);
    expect(await screen.findByRole("img", { name: "Página del PDF" })).toBeVisible();
    expect(mocks.sample.mock.calls[1][0]).toEqual({ document_type: "01", width: 80, logo_data_url: "data:image/png;base64,dGVzdA==", footer: "Gracias", subtitle: "Atención en salón" });
    expect(mocks.thermal).not.toHaveBeenCalled();
  });
});
