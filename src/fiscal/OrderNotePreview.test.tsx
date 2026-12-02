import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrderDetail } from "../types";
import { OrderNotePreview } from "./OrderNotePreview";

const read = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", () => ({ api: read }));
vi.mock("../lib/tenant", () => ({ useTenant: () => ({ context: { business: { id: 1, name: "Restaurante" } }, branch: { id: 2, name: "Sucursal" } }) }));
const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
const order: OrderDetail = {
  id: 81, business_id: 1, branch_id: 2, number: "ABC81", folio: 81, version: 1,
  channel: "delivery", source: "pos", status: "closed", payment_status: "paid", created_at: "2026-03-01T18:00:00Z",
  subtotal: 30, discount: 0, delivery_fee: 5, total: 35, paid_amount: 35, remaining_amount: 0, payments: [], kitchen_tickets: [],
  items: [{ id: 1, product_id: 4, quantity: 1, name: "Pizza", unit_price: 30, line_total: 30, status: "accepted", modifiers: [] }],
};
beforeEach(() => {
  read.mockReset().mockResolvedValue({ paper_width_mm: 58, template: { logo_data_url: logo, footer_enabled: true, footer_text: "¡Gracias por tu visita!" } });
  let nextUrl = 0;
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => `blob:nota-${++nextUrl}`);
    static revokeObjectURL = vi.fn();
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([58, 80])("previsualiza la nota con el ancho configurado de %i mm, logo, pie y delivery", async width => {
  read.mockResolvedValueOnce({ paper_width_mm: width, template: { logo_data_url: logo, footer_enabled: true, footer_text: "¡Gracias por tu visita!" } });
  const view = render(<OrderNotePreview order={order} onClose={vi.fn()} />);
  const paper = await screen.findByRole("region", { name: "Vista de la nota de venta" });
  expect(paper).toHaveTextContent("Pizza");
  expect(paper).toHaveTextContent("Envío");
  expect(paper).toHaveTextContent("S/ 35.00");
  expect(paper).toHaveTextContent("¡Gracias por tu visita!");
  expect(paper.querySelector("img")).toHaveAttribute("src", logo);
  expect(paper).not.toHaveTextContent("PRUEBA DE IMPRESIÓN");
  expect(paper.querySelector(".thermal-document")).toHaveAttribute("data-paper-width", String(width));
  expect(screen.queryByRole("button", { name: /\d+ mm/ })).not.toBeInTheDocument();
  expect(await screen.findByRole("link", { name: "Abrir nota para imprimir" })).toHaveAttribute("href", "blob:nota-1");
  expect(read).toHaveBeenCalledExactlyOnceWith("/orders/81/printing/customer-template", { signal: expect.any(AbortSignal) });
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:nota-1");
});

it("permite volver a consultar la plantilla si falla", async () => {
  read.mockRejectedValueOnce(new Error("Offline"));
  render(<OrderNotePreview order={order} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
  await waitFor(() => expect(screen.getByRole("link", { name: "Abrir nota para imprimir" })).toBeVisible());
  expect(read).toHaveBeenCalledTimes(2);
});
