import { expect, test, type BrowserContext, type Page, type WebSocketRoute } from "@playwright/test";

type SyntheticOrder = ReturnType<typeof order>;
type SyntheticEvidence = ReturnType<typeof evidence>;
type AudioAttempt = { src: string; rejected: boolean };

function order(id: number, options: { source?: string; yape?: boolean; draft?: boolean; old?: boolean } = {}) {
  const created = new Date(Date.now() - (options.old ? 600_000 : 0)).toISOString();
  return { id, business_id: 1, branch_id: 1, folio: id + 100, number: `VOICE-SYNTHETIC-${id}`,
    source: options.source || "whatsapp_agent", channel: "takeaway", status: options.draft ? "draft" : "sent_to_kitchen",
    payment_status: "pending", payment_method: options.yape ? "yape" : "cash", version: 1,
    created_at: created, sent_to_kitchen_at: options.draft ? null : created,
    customer_name: "Cliente sintético", customer_phone: null, table_id: null,
    subtotal: 30, total: 30, paid_amount: 0, remaining_amount: 30, delivery_fee: 0, discount: 0, notes: null,
    payments: [], payment_requests: [] as Record<string, unknown>[],
    items: [{ id: id * 10, product_id: 1, name: "Producto sintético", quantity: 1, unit_price: 30,
      line_total: 30, modifiers: [], status: "pending" }],
  };
}

function ticket(saved: SyntheticOrder) {
  return { id: saved.id * 100, order_id: saved.id, business_id: 1, branch_id: 1,
    order_number: saved.number, order_folio: saved.folio, source: saved.source, sequence: 1,
    station: "kitchen", kind: "standard", status: "queued", version: 1, channel: saved.channel,
    created_at: saved.created_at, fired_at: saved.sent_to_kitchen_at, print_count: 0,
    items: [{ item_id: saved.id * 10, name: "Producto sintético", quantity: 1, modifiers: [] }],
  };
}

function evidence(id: number, saved: SyntheticOrder, paymentRequestId: string | null = null) {
  return { id, order_id: saved.id, business_id: 1, branch_id: 1, provider: "yape",
    status: "evidence_received", payment_request_id: paymentRequestId,
    expected_amount: paymentRequestId ? 5 : 30, amount_detected: paymentRequestId ? 5 : 30,
    warnings: [], image_url: `/api/v1/payment-evidence/${id}/image`, created_at: new Date().toISOString(),
  };
}

async function prepare(context: BrowserContext, options: { manyOld?: boolean } = {}) {
  const orders = new Map<number, SyntheticOrder>();
  const proofs: SyntheticEvidence[] = [];
  const sockets = new Set<WebSocketRoute>();
  const reads: { path: string; page: number; size: number; status: string | null }[] = [];
  const forbidden: string[] = [];
  const state = { offline: false };
  for (let id = 1; id <= (options.manyOld ? 101 : 1); id++) orders.set(id, order(id, { old: true }));

  await context.addInitScript(() => {
    localStorage.setItem("impulsa.authMode", "dev");
    localStorage.setItem("impulsa.businessId", "1");
    localStorage.setItem("impulsa.branchId", "1");
    const runtime = window as unknown as { __voiceAttempts: AudioAttempt[]; __voiceReject: boolean; __voicePhysicalPrint: boolean };
    runtime.__voiceAttempts = JSON.parse(sessionStorage.getItem("voice-e2e:attempts") || "[]");
    runtime.__voiceReject = false;
    runtime.__voicePhysicalPrint = false;
    HTMLAudioElement.prototype.play = function () {
      runtime.__voiceAttempts.push({ src: this.src, rejected: runtime.__voiceReject });
      sessionStorage.setItem("voice-e2e:attempts", JSON.stringify(runtime.__voiceAttempts));
      if (runtime.__voiceReject) return Promise.reject(new DOMException("Synthetic autoplay policy", "NotAllowedError"));
      setTimeout(() => this.dispatchEvent(new Event("playing")), 0);
      setTimeout(() => this.dispatchEvent(new Event("ended")), 15);
      return Promise.resolve();
    };
    HTMLAudioElement.prototype.pause = () => {};
    let connected = false;
    Object.assign(window, { qz: {
      api: { setSha256Type: () => {} },
      websocket: { isActive: () => connected, connect: async () => { connected = true; }, disconnect: async () => { connected = false; } },
      printers: { find: async () => [], details: async () => [] }, configs: { create: () => ({}) },
      print: async () => { runtime.__voicePhysicalPrint = true; throw new Error("Physical printing is forbidden"); },
      security: { setCertificatePromise: () => {}, setSignaturePromise: () => {}, setSignatureAlgorithm: () => {} },
    } });
  });
  await context.routeWebSocket(/.*/, socket => {
    const url = new URL(socket.url());
    if (url.pathname !== "/api/v1/ws/branches/1") { socket.close(); return; }
    sockets.add(socket);
    socket.onClose(() => sockets.delete(socket));
    socket.send(JSON.stringify({ event: "connected", payload: { branch_id: 1 } }));
  });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
      if (!(url.hostname === "fonts.googleapis.com" && request.resourceType() === "stylesheet")) forbidden.push(`${request.method()} ${url.origin}`);
      return route.abort("blockedbyclient");
    }
    if (!url.pathname.startsWith("/api/v1/")) {
      if (url.port !== "5175") { forbidden.push(request.url()); return route.abort("blockedbyclient"); }
      return route.continue();
    }
    const path = url.pathname.slice("/api/v1".length);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (request.method() !== "GET") { forbidden.push(`${request.method()} ${path}`); return json({ detail: "Writes are forbidden" }, 403); }
    const page = Number(url.searchParams.get("page") || 1);
    const size = Number(url.searchParams.get("page_size") || 12);
    reads.push({ path, page, size, status: url.searchParams.get("status") });
    if (path === "/context") return json({ role: "owner", roles: ["owner"],
      business: { id: 1, slug: "voice-synthetic", name: "Restaurante sintético", status: "active", currency: "PEN", timezone: "America/Lima", modules: { pos: true, cash: true, inventory: true } },
      branches: [{ id: 1, business_id: 1, name: "Sucursal sintética", active: true }],
    });
    if (path === "/orders/printing/pending") return json({ branch_id: 1, items: [], next_after_order_id: null });
    if (path === "/agent-attention") return json([]);
    if (path === "/catalog") return json({ categories: [], products: [], modifier_groups: [], ingredients: [], promotions: [] });
    if (state.offline && ["/orders/workspace", "/payment-evidence", "/kitchen/commands"].includes(path)) return json({ detail: "Synthetic connection gap" }, 503);
    if (path === "/orders/workspace") {
      const rows = [...orders.values()].map(saved => ({ ...saved, item_count: 1, requires_review: proofs.some(proof => proof.order_id === saved.id) }));
      return json({ branch_id: 1, period: url.searchParams.get("period") || "all", view: url.searchParams.get("view") || "orders",
        items: rows.slice((page - 1) * size, page * size), page, page_size: size, total: rows.length, review_count: 0 });
    }
    if (path === "/kitchen/commands") {
      const rows = [...orders.values()].filter(saved => saved.sent_to_kitchen_at).map(ticket);
      return json({ items: rows.slice((page - 1) * size, page * size), total: rows.length,
        active_count: rows.length, page, page_size: size, view: "active" });
    }
    if (path === "/payment-evidence") return json(proofs.filter(proof => !url.searchParams.get("status") || proof.status === url.searchParams.get("status")));
    const detail = path.match(/^\/orders\/(\d+)\/detail$/);
    if (detail) {
      const saved = orders.get(Number(detail[1]));
      if (!saved) return json({ detail: "Unknown synthetic order" }, 404);
      return json({ order: saved, payments: [], tickets: saved.sent_to_kitchen_at ? [ticket(saved)] : [],
        payment_requests: saved.payment_requests, payment_evidence: proofs.filter(proof => proof.order_id === saved.id),
        payment_summary: { paid: 0, remaining: saved.total } });
    }
    const single = path.match(/^\/orders\/(\d+)$/);
    if (single) return json(orders.get(Number(single[1])));
    if (path === "/reports/dashboard") return json({ sales: 0, orders: 0, shipping: 0, average_ticket: 0, granularity: "day",
      series: [], weekdays: [], channels: [], services: [], payment_methods: [], top_products: [], bottom_products: [] });
    forbidden.push(`${request.method()} ${path}`);
    return json({ detail: "Synthetic endpoint not implemented" }, 404);
  });
  return { orders, proofs, reads, forbidden, state,
    emit(event: string, payload: unknown) { for (const socket of sockets) socket.send(JSON.stringify({ event, payload })); },
    disconnect() { for (const socket of sockets) socket.close(); sockets.clear(); },
    socketCount: () => sockets.size,
  };
}

async function attempts(page: Page): Promise<AudioAttempt[]> {
  return page.evaluate(() => (window as unknown as { __voiceAttempts: AudioAttempt[] }).__voiceAttempts || []);
}

async function clearAttempts(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __voiceAttempts: AudioAttempt[] }).__voiceAttempts = [];
    sessionStorage.removeItem("voice-e2e:attempts");
  });
}

async function activate(page: Page) {
  await page.getByRole("button", { name: "Activar sonido", exact: true }).click();
  await expect(page.getByRole("button", { name: "Avisos de voz activos", exact: true })).toBeVisible();
  await expect.poll(async () => (await attempts(page)).filter(item => item.src.endsWith("new-order.wav")).length).toBe(1);
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("impulsa.order-voice.v1:1:1") || "{}");
    return state.initialized;
  })).toBe(true);
  await expect(page.getByText("Preparando los avisos. El historial no sonará.", { exact: true })).toBeHidden();
}

async function refresh(page: Page) {
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("online")); });
}

test("agent cash, manual orders and Yape receipts use the correct voice without commercial writes", async ({ page, context }, testInfo) => {
  const fixture = await prepare(context, { manyOld: true });
  await page.goto("/pedidos");
  await activate(page);
  await expect.poll(() => fixture.reads.some(read => read.path === "/orders/workspace" && read.size === 100 && read.page === 2)).toBe(true);
  await expect.poll(() => fixture.reads.some(read => read.path === "/kitchen/commands" && read.size === 100 && read.page === 2)).toBe(true);
  // The activation check is the sole sound for the entire historical baseline.
  expect(await attempts(page)).toHaveLength(1);
  const layout = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
  expect(layout.document).toBeLessThanOrEqual(layout.width);
  expect(layout.body).toBeLessThanOrEqual(layout.width);
  const panel = await page.getByRole("region", { name: "Avisos de voz", exact: true }).boundingBox();
  expect(panel?.x).toBeGreaterThanOrEqual(0);
  expect(panel ? panel.x + panel.width : Infinity).toBeLessThanOrEqual(layout.width);
  if (testInfo.project.name === "mobile") {
    for (const button of [
      page.getByRole("button", { name: "Avisos de voz activos", exact: true }),
      page.getByRole("button", { name: "Probar sonido", exact: true }),
      page.getByRole("button", { name: "Silenciar avisos", exact: true }),
    ]) {
      const bounds = await button.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    }
  }
  await page.screenshot({ path: `.test-results/order-voice-${testInfo.project.name}.png` });
  await clearAttempts(page);

  const cash = order(201); fixture.orders.set(cash.id, cash);
  fixture.emit("kitchen.ticket_created", { order: cash, tickets: [ticket(cash)] });
  await expect.poll(async () => (await attempts(page)).length).toBe(1);
  expect((await attempts(page))[0].src).toMatch(/\/new-order\.wav$/);

  const manual = order(202, { source: "pos" }); fixture.orders.set(manual.id, manual);
  fixture.emit("kitchen.ticket_created", { order: manual, tickets: [ticket(manual)] });
  const draft = order(203, { yape: true, draft: true }); fixture.orders.set(draft.id, draft);
  const readsBefore = fixture.reads.length;
  await refresh(page);
  await expect.poll(() => fixture.reads.length).toBeGreaterThan(readsBefore);
  await expect(page.getByText("Preparando los avisos. El historial no sonará.", { exact: true })).toBeHidden();
  expect(await attempts(page)).toHaveLength(1);

  const original = evidence(301, draft); fixture.proofs.push(original);
  fixture.emit("payment_evidence.created", { order: draft, evidence: original });
  await expect.poll(async () => (await attempts(page)).length).toBe(2);
  expect((await attempts(page))[1].src).toMatch(/\/new-order\.wav$/);

  const deliveryRequest = { id: "synthetic-delivery", order_id: draft.id, method: "yape", purpose: "delivery", status: "evidence_received", amount: 5 };
  draft.payment_requests.push(deliveryRequest);
  const delivery = evidence(302, draft, deliveryRequest.id); fixture.proofs.push(delivery);
  fixture.emit("payment_evidence.created", { order: draft, evidence: delivery });
  await expect.poll(async () => (await attempts(page)).length).toBe(3);
  expect((await attempts(page))[2].src).toMatch(/\/new-evidence\.wav$/);
  fixture.emit("payment_evidence.created", { order: draft, evidence: delivery });
  fixture.emit("kitchen.ticket_created", { order: cash, tickets: [ticket(cash)] });
  await refresh(page);
  await expect(page.getByRole("button", { name: "Avisos de voz activos", exact: true })).toBeVisible();
  expect(await attempts(page)).toHaveLength(3);
  expect(await page.evaluate(() => (window as unknown as { __voicePhysicalPrint: boolean }).__voicePhysicalPrint)).toBe(false);
  expect(fixture.forbidden).toEqual([]);
});

test("voice survives navigation and reload without repeating the previous order", async ({ page, context }) => {
  const fixture = await prepare(context);
  await page.goto("/pedidos"); await activate(page); await clearAttempts(page);
  const menu = page.getByRole("button", { name: "Abrir menú", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Menú", exact: true }).click();
  await expect(page).toHaveURL(/\/catalogo$/);
  const saved = order(211); fixture.orders.set(saved.id, saved);
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await expect.poll(async () => (await attempts(page)).length).toBe(1);
  await page.reload();
  await expect(page.getByRole("button", { name: "Avisos de voz activos", exact: true })).toBeVisible();
  await clearAttempts(page);
  const before = fixture.reads.length;
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await refresh(page);
  await expect.poll(() => fixture.reads.length).toBeGreaterThan(before);
  expect(await attempts(page)).toHaveLength(0);
  expect(fixture.forbidden).toEqual([]);
});

test("two tabs in the same browser announce one shared event once", async ({ page, context }) => {
  const fixture = await prepare(context);
  await page.goto("/pedidos"); await activate(page); await clearAttempts(page);
  const second = await context.newPage(); await second.goto("/pedidos");
  await expect(second.getByRole("button", { name: "Avisos de voz activos", exact: true })).toBeVisible();
  await clearAttempts(second);
  await expect.poll(fixture.socketCount).toBeGreaterThanOrEqual(2);
  const saved = order(221); fixture.orders.set(saved.id, saved);
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await expect.poll(async () => (await attempts(page)).length + (await attempts(second)).length).toBe(1);
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await refresh(page); await refresh(second);
  await expect(second.getByRole("button", { name: "Avisos de voz activos", exact: true })).toBeVisible();
  expect((await attempts(page)).length + (await attempts(second)).length).toBe(1);
  expect(fixture.forbidden).toEqual([]);
});

test("autoplay rejection asks for reactivation and stops automatic retries", async ({ page, context }) => {
  const fixture = await prepare(context);
  await page.goto("/pedidos"); await activate(page); await clearAttempts(page);
  await page.evaluate(() => { (window as unknown as { __voiceReject: boolean }).__voiceReject = true; });
  const saved = order(231); fixture.orders.set(saved.id, saved);
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await expect(page.getByRole("alert").filter({ hasText: "El navegador bloqueó el sonido. Actívalo para escuchar los avisos." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Activar sonido", exact: true })).toBeVisible();
  expect(await attempts(page)).toHaveLength(1);
  const before = fixture.reads.length;
  fixture.emit("kitchen.ticket_created", { order: saved, tickets: [ticket(saved)] });
  await refresh(page);
  await expect.poll(() => fixture.reads.length).toBeGreaterThan(before);
  expect(await attempts(page)).toHaveLength(1);
  await page.evaluate(() => { (window as unknown as { __voiceReject: boolean }).__voiceReject = false; });
  await clearAttempts(page); await activate(page);
  expect(fixture.forbidden).toEqual([]);
});

test("reconnection summarizes several missed events without replaying historical jobs", async ({ page, context }) => {
  const fixture = await prepare(context);
  await page.goto("/pedidos"); await activate(page); await clearAttempts(page);
  fixture.state.offline = true;
  fixture.disconnect();
  const first = order(241), second = order(242);
  fixture.orders.set(first.id, first); fixture.orders.set(second.id, second);
  fixture.state.offline = false;
  await refresh(page);
  await expect.poll(async () => (await attempts(page)).length).toBe(1);
  expect((await attempts(page))[0].src).toMatch(/\/pending-summary\.wav$/);
  const before = fixture.reads.length;
  await refresh(page);
  await expect.poll(() => fixture.reads.length).toBeGreaterThan(before);
  expect(await attempts(page)).toHaveLength(1);
  expect(fixture.forbidden).toEqual([]);
});
