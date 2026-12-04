import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OrderReceipts } from "./OrderReceipts";
import type { OrderDetail } from "../types";

vi.mock("./ScopedOrderReceipts", () => { throw new TypeError("Failed to fetch dynamically imported module"); });
vi.mock("./access", () => ({ canManageFiscal: () => true, canUseFiscalSales: () => true }));
vi.mock("../lib/auth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("../lib/tenant", () => ({
  useTenant: () => ({ context: { business: { id: 1 } }, branch: { id: 2 } }),
}));

afterEach(() => { cleanup(); localStorage.clear(); });

it("conserva el detalle del pedido si falla la descarga de los comprobantes", async () => {
  localStorage.setItem("impulsa.authMode", "supabase");
  const print = vi.fn();
  const order = { id: 37, business_id: 1, branch_id: 2 } as OrderDetail;
  render(<OrderReceipts order={order} disabled={false} onPrint={print}>
    {({ history }) => <article><h2>Pedido 37</h2>{history}</article>}
  </OrderReceipts>);
  expect(await screen.findByRole("button", { name: "Recargar el POS" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Pedido 37" })).toBeVisible();
  expect(print).not.toHaveBeenCalled();
});
