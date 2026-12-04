import { readFile } from "node:fs/promises";
import { expect, test, type BrowserContext } from "@playwright/test";

import { historyDetail } from "./helpers/table-history-data";

type PrintStage = "reserved" | "printable" | "accepted";

async function openSession(context: BrowserContext, pilot: boolean, origin: string, mode: "settings" | "issue" | "preview" = "settings", role: "owner" | "manager" | "cashier" = "owner", printStage: () => PrintStage = () => "accepted", reservation?: Promise<void>, paperWidth: 58 | 80 = 80) {
  const orderAvailable = mode !== "settings";
  const issuing = mode === "issue";
  const issuer = { environment: "production", tax_regime: "RMT", verified_at: "2026-10-01", legal_name: "Emisor de prueba S.A.C.", ruc: "20999999991",
    series: [{ document_type: "01", series: "F001", enabled: true }, { document_type: "03", series: "B001", enabled: true }] };
  const customer = { document_type: "DNI", document_number: "00000001", name: "Cliente de prueba" };
  const detail = historyDetail(301)!;
  const order = { ...detail.order, customer_name: customer.name, branch_id: 8, business_id: 7, delivery_fee_status: "final", channel: "delivery",
    items: [{ ...detail.order.items[0], name: "Menú del día", quantity: 1, unit_price: 10, line_total: 10 }], subtotal: 10, delivery_fee: 5, total: 15, paid_amount: 15, remaining_amount: 0, payment_status: "paid" };
  const snapshot = { issuer, customer, order_id: order.id, order_version: order.version, order_folio: order.folio, document_type: "03", items: [
    { order_item_id: order.items[0].id, quantity: "1", description: "Menú del día", total: "10.00" },
    { order_item_id: null, quantity: "1", description: "Servicio de entrega", total: "5.00" }],
    total: "15.00", taxable_base: "12.71", tax_amount: "2.29", discount: "0.00", delivery_fee: "5.00" };
  let issued = false;
  const accepted = { id: "fixture-document", document_type: "03", order_id: order.id, series: "B001", number: 1, environment: "production",
    version: 3, pos_thermal_available: true, pos_thermal_width_mm: 80, file_name: "20999999991-03-B001-00000001",
    provider_status: "ACEPTADO", local_status: "accepted", total: "15.00", faults: [], notes: [], snapshot, artifacts: [
      { id: "fixture-pdf", format: "ticket80mm", kind: "pdf", media_type: "application/pdf" }] };
  function currentDocument() {
    const stage = printStage();
    if (stage === "accepted") return accepted;
    return { ...accepted, version: stage === "reserved" ? 1 : 2, provider_status: "PENDIENTE", local_status: "pending",
      pos_thermal_available: stage === "printable", artifacts: [] };
  }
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
      user: { id: "fixture", name: "Encargado de prueba", roles: [role] }, csrf_token: "test-csrf" });
    if (path === "/context") return respond({ role, roles: [role], fiscal_pilot_enabled: pilot, fiscal_management_enabled: pilot && role === "owner", fiscal_sales_enabled: pilot,
      ...(issuing ? {fiscal_commercial_enabled: true, fiscal_sales_branch_ids: [8], fiscal_pilot_enabled: false} : {}),
      fiscal_pilot_branch_id: pilot ? 8 : null, business, branches: [{ id: 8, business_id: 7, name: "Sucursal de prueba", active: true }] });
    if (path === "/orders/printing/pending") return respond({ branch_id: 8, items: [], next_after_order_id: null });
    if (path === "/settings/business") return respond({ ...business, country_code: "PE", version: 1 });
    if (orderAvailable && path === "/orders/workspace") return respond({ items: [{ ...order, requires_review: false, item_count: order.items.length }],
      page: 1, page_size: 12, total: 1, review_count: 0, branch_id: 8, period: url.searchParams.get("period"), view: url.searchParams.get("view") });
    if (orderAvailable && path === "/orders/301/detail") return respond({ ...detail, order });
    if (orderAvailable && path === "/agent-attention") return respond({ items: [] });
    if (orderAvailable && path === "/catalog") return respond({ categories: [], products: [], modifier_groups: [], promotions: [] });
    if (orderAvailable && path === "/fiscal/documents" && method === "GET") return respond({ items: issued ? [currentDocument()] : [] });
    if (orderAvailable && path === "/fiscal/identity-lookup") return respond({ status: "found", name: customer.name, source: "restaurant_history" });
    if (orderAvailable && path === "/fiscal/previews") {
      const payload = route.request().postDataJSON();
      return respond({ preview_hash: "preview", snapshot: { ...snapshot, customer: payload.customer, document_type: payload.document_type }, environment: "production",
        issues: issuing ? [] : [{ code: "FISCAL_PILOT_PAUSED", message: "Puedes revisar los importes. La emisión del piloto está pausada." }], emission_allowed: issuing });
    }
    if (issuing && path === "/fiscal/documents" && method === "POST") {
      expect(route.request().headers()["idempotency-key"]).toBeTruthy();
      const payload = route.request().postDataJSON();
      expect(payload.preview_hash).toBe("preview");
      expect(payload.order_id).toBe(order.id);
      accepted.document_type = payload.document_type;
      accepted.series = payload.document_type === "01" ? "F001" : "B001";
      accepted.file_name = `20999999991-${accepted.document_type}-${accepted.series}-00000001`;
      accepted.snapshot = { ...snapshot, document_type: payload.document_type, customer: payload.customer };
      await reservation;
      issued = true;
      return respond(currentDocument());
    }
    if (issuing && path === "/fiscal/documents/fixture-document") return respond(currentDocument());
    if (issuing && path === "/fiscal/documents/fixture-document/receipt-printer") {
      return respond({ branch_id: 8, paper_width_mm: paperWidth, printer_name: null, copies: 1, print_language: "pixel" });
    }
    if (issuing && path === `/fiscal/documents/fixture-document/thermal/${paperWidth}`) {
      expect(currentDocument().pos_thermal_available).toBe(true);
      return route.fulfill({ contentType: "application/pdf", body: samplePdf(paperWidth, currentDocument().series) });
    }
    if (pilot && path === (role === "cashier" ? "/fiscal/sales-profile" : "/fiscal/settings")) return respond({ configured: true, issuer, production_enabled: issuing, production_preview_enabled: true,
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
test("recupera comprobantes tras perder el módulo de una versión anterior", async ({ context, page, baseURL }) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin, "issue", "owner");
  const module = /\/ScopedOrderReceipts(?:\.tsx|-[\w-]+\.js)(?:\?.*)?$/;
  await page.route(module, route => route.fulfill({ status: 404, body: "Not Found" }));
  await page.goto("/pedidos");
  const openOrder = page.getByRole("button", { name: /Abrir pedido 301 de/ }).filter({ visible: true });
  await openOrder.click();
  await expect(page.getByRole("button", { name: "Imprimir pedido", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recargar el POS" })).toBeVisible();
  await page.unroute(module);
  await page.getByRole("button", { name: "Recargar el POS" }).click();
  await openOrder.click();
  await expect(page.getByRole("button", { name: "Opciones de impresión" })).toBeVisible();
  expect(requests.filter(request => request.startsWith("POST"))).toEqual([]);
});

test("el dueño registra la ficha de su sucursal y vincula una boleta de Nuevo RUS", async ({ context, page, baseURL }) => {
  await openSession(context, false, new URL(baseURL!).origin);
  const business = { id: 7, name: "Restaurante de muestra", modules: { pos: true, cash: true } };
  const branch = { id: 8, business_id: 7, name: "Sucursal de muestra", active: true };
  await context.route("**/api/v1/context", route => route.fulfill({ json: { role: "owner", roles: ["owner"], business, branches: [branch],
    fiscal_commercial_enabled: true, fiscal_link_enabled: true, fiscal_sales_enabled: true, fiscal_sales_branch_ids: [branch.id] } }));
  let issuer: Record<string, unknown> | null = null;
  let linked = false;
  await context.route("**/api/v1/fiscal/settings", route => {
    if (route.request().method() === "PUT") {
      expect(route.request().headers()["x-branch-id"]).toBe("8");
      issuer = { ...route.request().postDataJSON(), version: 1 };
      expect(issuer).toMatchObject({ environment: "production", series: [], tax_regime: "NRUS", address: "", ubigeo: "", verification_note: "" });
    }
    return route.fulfill({ json: { configured: !!issuer, issuer, production_enabled: linked } });
  });
  await context.route("**/api/v1/fiscal/identity-lookup", route => route.fulfill({ json: { status: "found", name: "Restaurante de muestra", source: "apisunat" } }));
  await context.route("**/api/v1/fiscal/link*", route => {
    expect(route.request().headers()["x-branch-id"]).toBe("8");
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({environment: "production", boleta_series: "B017", identity_confirmed: true});
      expect(body.factura_series).toBeUndefined();
      linked = true;
    }
    return route.fulfill({json: {environment: "production", business_id: business.id, branch_id: branch.id, ruc: issuer?.ruc,
      legal_name: issuer?.legal_name, tax_regime: "NRUS", configured: linked, profile_ready: !!issuer, boleta_series: linked ? "B017" : null, factura_series: null}});
  });
  await page.goto("/configuracion/sunat");
  await page.getByRole("button", {name: "Registrar ficha fiscal"}).click();
  await page.getByLabel("RUC del emisor").fill("20999999991");
  await expect(page.getByLabel("Razón social del emisor")).toHaveValue("Restaurante de muestra");
  await page.getByLabel("Régimen tributario", {exact:true}).selectOption("NRUS");
  await page.getByLabel(/Confirmo que los datos/).check();
  await page.getByRole("button", {name: "Guardar ficha fiscal"}).click();
  await expect(page.getByText("Ficha fiscal guardada.")).toBeVisible();
  await page.getByRole("button", {name: "Vincular con APISUNAT"}).click();
  await expect(page.getByRole("combobox", {name: "Ambiente", exact: true})).toHaveValue("production");
  await page.getByRole("textbox", { name: "personaId", exact: true }).fill("test_persona");
  await page.getByLabel("personaToken").fill("test_credential_only");
  await page.getByLabel("RUC de la ficha de APISUNAT").fill("20999999991");
  await page.getByLabel("Serie de boleta").fill("B017");
  await expect(page.getByLabel(/Serie de factura/)).toHaveCount(0);
  await page.getByLabel(/He cotejado/).check();
  await page.getByRole("button", {name: "Verificar y guardar"}).click();
  await expect(page.getByText("Conexión verificada y guardada en producción.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Serie de boleta")).toHaveValue("B017");
  await expect(page.getByLabel("personaToken")).toBeEmpty();
});

test("abre el registro de acceso SOL del emisor en otra pestaña sin escribir en el POS", async ({ context, page, baseURL }, info) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin);
  const portalUrl = "https://apisunat.com/";
  await context.route(portalUrl, route => route.fulfill({ contentType: "text/html", body: "<title>Portal simulado</title>" }));

  await page.goto("/configuracion/sunat");
  const card = page.locator("section.settings-card").filter({ has: page.getByRole("heading", { name: "Tu acceso a SUNAT", exact: true }) });
  const link = card.getByRole("link", { name: /Registrar acceso SOL en APISUNAT/ });
  await expect(card).toContainText("20999999991");
  await expect(link).toHaveAttribute("href", portalUrl);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /\bnoopener\b/);
  await expect(link).toHaveAttribute("rel", /\bnoreferrer\b/);
  await expect(card.locator("input[type=password], input[type=file]")).toHaveCount(0);
  await card.screenshot({ path: info.outputPath("acceso-sol.png") });

  const [portal] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await expect(portal).toHaveTitle("Portal simulado");
  expect(await portal.evaluate(() => window.opener === null && document.referrer === "")).toBe(true);
  await portal.close();
  await expect(page).toHaveURL(/\/configuracion\/sunat$/);
  await expect(page.getByText("Pausada", { exact: true })).toBeVisible();
  expect(requests.filter(request => !request.startsWith("GET "))).toEqual([]);
});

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

test("el dueño fuera del piloto puede iniciar el alta oficial sin consultar ni habilitar la emisión", async ({ context, page, baseURL }) => {
  const requests = await openSession(context, false, new URL(baseURL!).origin);
  await page.goto("/configuracion/sunat");
  const access = page.getByRole("link", { name: /Registrar acceso SOL en APISUNAT/ });
  await expect(access).toBeVisible();
  await expect(access).toHaveAttribute("href", "https://apisunat.com/");
  await expect(page.getByRole("button", { name: "Verificar conexión" })).toHaveCount(0);
  await expect(page.locator("input[type=file], input[type=password]")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("el encargado fuera del piloto conserva los ajustes ordinarios incluso en la ruta SUNAT", async ({ context, page, baseURL }) => {
  const requests = await openSession(context, false, new URL(baseURL!).origin, "settings", "manager");
  await page.goto("/configuracion/sunat");
  await expect(page.getByRole("heading", { name: "General", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "SUNAT", exact: true })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "SUNAT", exact: true })).toHaveCount(0);
  await expect(page.getByText("Conexión con APISUNAT", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Registrar acceso SOL en APISUNAT/ })).toHaveCount(0);
  expect(requests).toEqual([]);
});

function samplePdf(paperWidth: number, series: string) {
  const body = [
    "BT /F1 10 Tf 10 151 Td 15 TL",
    "(Restaurante de prueba) Tj T*",
    `(${series}-00000001) Tj T*`,
    "(Menu del dia    S/ 10.00) Tj T*",
    "(Entrega          S/ 5.00) Tj T*",
    "(TOTAL           S/ 15.00) Tj ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(paperWidth * 72 / 25.4).toFixed(2)} 165] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((item, index) => {
    offsets.push(pdf.length);
    pdf += (index + 1) + " 0 obj\n" + item + "\nendobj\n";
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => String(n).padStart(10, "0") + " 00000 n \n").join("");
  return Buffer.from(pdf + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n` + xref + "\n%%EOF\n");
}

test("al emitir una boleta abre el ticket de la impresora de 58 mm sobre el mismo pedido", async ({ context, page, baseURL }, info) => {
  let stage: PrintStage = "reserved";
  let reserve!: () => void;
  const reservation = new Promise<void>(resolve => { reserve = resolve; });
  const requests = await openSession(context, true, new URL(baseURL!).origin, "issue", "owner", () => stage, reservation, 58);
  await page.goto("/pedidos");
  await page.getByRole("button", { name: /Abrir pedido 301 de/ }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Opciones de impresión" }).click();
  await page.getByRole("menuitem", { name: "Boleta" }).click();
  await page.getByLabel("Número de DNI").fill("00000001");
  await expect(page.getByLabel("Nombre del cliente (opcional)")).toHaveValue("Cliente de prueba");
  const buyer = page.getByRole("dialog", { name: "Boleta de venta" });
  await expect(buyer).toContainText(/15[.,]00/);
  await expect(buyer).toContainText(/5[.,]00/);
  await page.getByLabel("Número de DNI").press("Enter");
  await expect(buyer.getByRole("button", { name: "Emitir boleta", exact: true })).toBeEnabled();
  expect(requests.filter(value => value === "POST /fiscal/previews")).toHaveLength(0);
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(0);
  await buyer.getByRole("button", { name: "Emitir boleta", exact: true }).dblclick();
  reserve();
  const receipt = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Imprimir", exact: true }) }).last();
  const print = receipt.getByRole("button", { name: "Imprimir", exact: true });
  const save = receipt.getByRole("button", { name: "Guardar", exact: true });
  await expect(print).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(page.getByLabel("Comprobantes de caja")).toHaveCount(0);
  stage = "printable";
  await expect(receipt.getByRole("img", { name: "Página 1 del comprobante" })).toBeVisible();
  await expect(print).toBeEnabled();
  await expect(save).toBeEnabled();
  await expect(receipt.getByRole("button")).toHaveCount(3); // Close and the two receipt actions.
  await expect(receipt.getByRole("combobox")).toHaveCount(0);
  expect(requests).toContain("GET /fiscal/documents/fixture-document/thermal/58");
  expect(requests).not.toContain("GET /fiscal/documents/fixture-document/thermal/80");
  stage = "accepted";
  const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
  expect(download.suggestedFilename()).toMatch(/B001.*\.pdf$/i);
  expect(await download.failure()).toBeNull();
  expect(await readFile((await download.path())!)).toEqual(samplePdf(58, "B001"));
  await receipt.screenshot({ path: info.outputPath("boleta-en-el-pedido.png") });
  await receipt.getByRole("button", { name: /cerrar/i }).click();
  await expect(page.getByRole("button", { name: "Opciones de impresión" })).toBeVisible();
  await page.getByRole("button", { name: /Boleta.*B001-00000001/ }).click();
  await expect(print).toBeEnabled();
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(1);
});

test("el cajero prepara el comprador del pedido y emite su factura desde el menú", async ({ context, page, baseURL }) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin, "issue", "cashier");
  // Observe the real print layout while keeping the test away from system printers.
  await page.addInitScript(() => {
    window.document.addEventListener("load", event => {
      const frame = event.target;
      if (!(frame instanceof HTMLIFrameElement) || frame.title !== "Impresión del comprobante" || !frame.contentWindow) return;
      frame.contentWindow.print = () => {
        const layout = frame.contentDocument!;
        const image = layout.querySelector("img");
        if (image?.complete && image.naturalWidth && layout.querySelector("style")?.textContent?.includes("80mm")) {
          window.document.body.dataset.testPrintedProof = "80";
        }
        frame.contentWindow?.dispatchEvent(new Event("afterprint"));
      };
    }, true);
  });
  await page.goto("/pedidos");
  await page.getByRole("button", { name: /Abrir pedido 301 de/ }).filter({ visible: true }).click();
  const menu = page.getByRole("button", { name: "Opciones de impresión" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Factura", exact: true }).click();
  await page.getByLabel("Número de RUC").fill("20999999991");
  await expect(page.getByLabel("Razón social (para la factura)")).toHaveValue("Cliente de prueba");
  await page.getByRole("button", { name: "Guardar datos en este pedido" }).click();
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(0);
  await menu.click();
  await page.getByRole("menuitem", { name: "Emitir factura", exact: true }).click();
  const receipt = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Guardar", exact: true }) }).last();
  await expect(receipt).toContainText("F001-00000001");
  await expect(receipt.getByRole("img", { name: "Página 1 del comprobante" })).toBeVisible();
  await expect(receipt.getByRole("button", { name: "Imprimir", exact: true })).toBeEnabled();
  await expect(receipt.getByRole("button")).toHaveCount(3);
  await expect(receipt.getByRole("combobox")).toHaveCount(0);
  expect(requests).toContain("GET /fiscal/documents/fixture-document/thermal/80");
  await receipt.getByRole("button", { name: "Imprimir", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-test-printed-proof", "80");
  await receipt.getByRole("button", { name: /cerrar/i }).click();
  await menu.click();
  await page.getByRole("menuitem", { name: "Boleta", exact: true }).click();
  await expect(receipt).toContainText("F001-00000001");
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(1);
});

test("revisa la factura con delivery y mantiene bloqueada la emisión del piloto pausado", async ({ context, page, baseURL }, info) => {
  const requests = await openSession(context, true, new URL(baseURL!).origin, "preview");
  await page.goto("/pedidos");
  await page.getByRole("button", { name: /Abrir pedido 301 de/ }).filter({ visible: true }).click();
  await page.getByRole("button", { name: "Opciones de impresión" }).click();
  await page.getByRole("menuitem", { name: "Factura" }).click();
  await page.getByLabel("Número de RUC").fill("20999999991");
  await expect(page.getByLabel("Razón social (para la factura)")).toHaveValue("Cliente de prueba");
  await page.getByRole("button", { name: "Revisar comprobante" }).click();
  const summary = page.getByRole("region", { name: "Resumen calculado por el servidor" });
  await expect(summary.getByText(/Servicio de entrega/)).toBeVisible();
  for (const amount of ["12.71", "2.29", "15.00"]) await expect(summary.locator("dd").filter({ hasText: amount })).toBeVisible();
  await expect(summary.getByRole("checkbox")).toBeDisabled();
  await expect(summary.getByRole("button", { name: "Confirmar emisión en producción" })).toBeDisabled();
  expect(requests.filter(value => value === "POST /fiscal/previews")).toHaveLength(1);
  expect(requests.filter(value => value === "POST /fiscal/documents")).toHaveLength(0);
  await summary.screenshot({ path: info.outputPath("factura-delivery-pausada.png") });
});
