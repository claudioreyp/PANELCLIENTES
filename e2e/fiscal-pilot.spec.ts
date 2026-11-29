import { expect, test, type BrowserContext } from "@playwright/test";

import { historyDetail } from "./helpers/table-history-data";

async function openSession(context: BrowserContext, pilot: boolean, origin: string, issue = false) {
  const issuer = { environment: "production", tax_regime: "RMT", verified_at: "2026-10-01", legal_name: "Emisor de prueba S.A.C.", ruc: "20999999991" };
  const customer = { document_type: "DNI", document_number: "00000001", name: "Cliente de prueba" };
  const detail = historyDetail(301)!;
  const order = { ...detail.order, customer_name: customer.name, branch_id: 8, business_id: 7, delivery_fee_status: "final" };
  const snapshot = { issuer, customer, items: order.items.map(item => ({ order_item_id: item.id, quantity: String(item.quantity), description: item.name, total: item.line_total.toFixed(2) })),
    total: "32.00", taxable_base: "27.12", tax_amount: "4.88", discount: "0.00", delivery_fee: "0.00" };
  let issued = false;
  const accepted = { id: "fixture-document", document_type: "03", order_id: order.id, series: "B001", number: 1, environment: "production",
    provider_status: "ACEPTADO", local_status: "accepted", total: "32.00", faults: [], notes: [], snapshot, artifacts: [
      { id: "fixture-pdf", format: "ticket80mm", kind: "pdf", media_type: "application/pdf" }] };
  const requests: string[] = [];
  await context.addInitScript(() => {
    localStorage.setItem("impulsa.authMode", "device");
    localStorage.setItem("impulsa.businessId", "7");
    localStorage.setItem("impulsa.branchId", "8");
  });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/v1/")) {
      return url.origin === origin ? route.continue() : route.abort();
    }
    const path = url.pathname.slice("/api/v1".length);
    const respond = (json: unknown) => route.fulfill({ json });
    const method = route.request().method();
    if (method === "OPTIONS") return route.fulfill({ status: 204 });
    if (path.startsWith("/fiscal/")) requests.push(method + " " + path);
    const business = { id: 7, slug: "test", name: "Restaurante de prueba", status: "active", plan: "pro", currency: "PEN", timezone: "America/Lima", modules: { pos: true, cash: true } };
    if (path === "/auth/devices/session") return respond({ linked: true, business_id: 7, branch_id: 8, branch_name: "Sucursal de prueba",
      user: { id: "fixture", name: "Encargado de prueba", roles: ["owner"] }, csrf_token: "test-csrf" });
    if (path === "/context") return respond({ role: "owner", roles: ["owner"], fiscal_pilot_enabled: pilot,
      fiscal_pilot_branch_id: pilot ? 8 : null, business, branches: [{ id: 8, business_id: 7, name: "Sucursal de prueba", active: true }] });
    if (path === "/orders/printing/pending") return respond({ branch_id: 8, items: [], next_after_order_id: null });
    if (path === "/settings/business") return respond({ ...business, country_code: "PE", version: 1 });
    if (issue && path === "/orders/workspace") return respond({ items: [{ ...order, paid_amount: 32, requires_review: false, item_count: order.items.length }],
      page: 1, page_size: 12, total: 1, review_count: 0, branch_id: 8, period: url.searchParams.get("period"), view: url.searchParams.get("view") });
    if (issue && path === "/orders/301/detail") return respond({ ...detail, order });
    if (issue && path === "/agent-attention") return respond({ items: [] });
    if (issue && path === "/catalog") return respond({ categories: [], products: [], modifier_groups: [], promotions: [] });
    if (issue && path === "/fiscal/documents" && method === "GET") return respond({ items: issued ? [accepted] : [] });
    if (issue && path === "/fiscal/identity-lookup") return respond({ status: "found", name: customer.name, source: "restaurant_history" });
    if (issue && path === "/fiscal/previews") return respond({ preview_hash: "preview", snapshot, environment: "production", issues: [], emission_allowed: true });
    if (issue && path === "/fiscal/documents" && method === "POST") {
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      expect(route.request().postDataJSON().preview_hash).toBe("preview");
      issued = true; return respond(accepted);
    }
    if (issue && path === "/fiscal/documents/fixture-document") return respond(accepted);
    if (issue && path === "/fiscal/documents/fixture-document/artifacts/fixture-pdf") {
      return route.fulfill({ contentType: "application/pdf", body: samplePdf() });
    }
    if (pilot && path === "/fiscal/settings") return respond({ configured: true, issuer, production_enabled: issue,
      credential_status: { configured: true, environment: "production" }, first_production_accepted_at: null });
    if (pilot && path === "/fiscal/verify-connection" && method === "POST") {
      expect(route.request().headers()["x-csrf-token"]).toBe("test-csrf");
      return respond({ verified: true, environment: "production", checked_at: "2026-11-01T14:00:00Z" });
    }
    return route.fulfill({ status: 404, json: { detail: "Sin datos de prueba." } });
  });
  return requests;
}

test.use({ serviceWorkers: "block" });
test("verifica la credencial sin iniciar una emisión y muestra la primera aceptación por separado", async ({ context, page, baseURL }, info) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin);
  await page.goto("/configuracion/sunat");
  await expect(page.getByRole("heading", { name: "Emisor", exact: true })).toBeVisible();
  await expect(page.getByText("Pausada", { exact: true })).toBeVisible();
  await expect(page.locator("dd").filter({ hasText: /^Pendiente$/ })).toBeVisible();
  await page.getByRole("button", { name: "Verificar conexión" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Credencial verificada" })).toBeVisible();
  expect(await page.locator("input[type=file], input[type=password]").count()).toBe(0);
  expect(requests.filter(r => r.startsWith("POST"))).toEqual(["POST /fiscal/verify-connection"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("heading", { name: "SUNAT", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("ajustes-fiscales.png"), fullPage: true });
});

test("un restaurante fuera del piloto conserva los ajustes ordinarios incluso en la ruta SUNAT", async ({ context, page, baseURL }) => {
  const requests = await openSession(context, false, new URL(baseURL!).origin);
  await page.goto("/configuracion/sunat");
  await expect(page.getByRole("heading", { name: "General", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "SUNAT", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "SUNAT", exact: true })).toHaveCount(0);
  await expect(page.getByText("Conexión con APISUNAT", { exact: true })).toHaveCount(0);
  expect(requests).toEqual([]);
});

function samplePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 110] /Resources << >> /Contents 4 0 R >>",
    "<< /Length 0 >>\nstream\n\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((item, index) => {
    offsets.push(pdf.length);
    pdf += (index + 1) + " 0 obj\n" + item + "\nendobj\n";
  });
  const xref = pdf.length;
  pdf += "xref\n0 5\n0000000000 65535 f \n" + offsets.slice(1).map(n => String(n).padStart(10, "0") + " 00000 n \n").join("");
  return Buffer.from(pdf + "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
}

test("desde un pedido pagado revisa el IGV, confirma una vez y abre el PDF aceptado", async ({ context, page, baseURL }, info) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin, true);
  await page.goto("/pedidos");
  await page.getByRole("button", { name: /Abrir pedido 301 de/ }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Opciones de impresión" }).click();
  await page.getByRole("menuitem", { name: "Boleta" }).click();
  await page.getByLabel("Número de DNI").fill("00000001");
  await expect(page.getByLabel("Nombre del cliente (opcional)")).toHaveValue("Cliente de prueba");
  await page.getByRole("button", { name: "Revisar comprobante" }).click();
  const summary = page.getByRole("region", { name: "Resumen calculado por el servidor" });
  await expect(summary.getByText("IGV")).toBeVisible();
  await expect(summary.getByText(/4.88/)).toBeVisible();
  await expect(summary.getByRole("button", { name: "Confirmar emisión en producción" })).toBeDisabled();
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(0);
  await summary.screenshot({ path: info.outputPath("revision-boleta.png") });
  await summary.getByRole("checkbox").check();
  await summary.getByRole("button", { name: "Confirmar emisión en producción" }).click();
  await expect(page.getByText("Aceptado", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "Vista de impresión" }).click();
  await expect(page.getByRole("img", { name: "Página 1 del comprobante" })).toBeVisible();
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(1);
});
