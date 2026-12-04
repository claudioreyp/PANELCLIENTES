import { expect, test, type Page } from "@playwright/test";

// All account, API and gateway responses are local fixtures; no WhatsApp session is opened.
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWQAAAABJRU5ErkJggg==";
const nextPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
const origin = "http://127.0.0.1:5175";

async function localAccount(page: Page, id: number, role = "owner") {
  let phone: string | null = id === 101 ? "A" : "C";
  let posts = 0;
  let currentQr = png;
  let preparing = false;
  let failRead = false;
  let dropAcknowledgement = false;
  const tenant = `Local ${id}`;
  const writes: string[] = [];
  await page.routeWebSocket(/.*/, () => {});
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === origin && url.pathname === "/src/lib/supabase.ts") {
      const session = { user: { id: `account-${id}`, email: `local${id}@example.test` }, access_token: `local-test-${id}` };
      return route.fulfill({ contentType: "text/javascript", body: `
        export const supabase = { auth: {
          getSession: async () => ({ data: { session: ${JSON.stringify(session)} } }),
          onAuthStateChange: () => ({ data: {subscription: {unsubscribe() {}}} })
        } }; export const createRecoverySupabase = () => null;
      ` });
    }
    if (url.origin === origin && url.pathname.startsWith("/whatsapp-qr/")) {
      const headers = req.headers();
      if (headers.authorization !== `Bearer local-test-${id}` || headers["x-branch-id"] !== String(id) || headers["x-business-id"] !== String(id) || role !== "owner") {
        return route.fulfill({ status: 403 });
      }
      if (url.pathname === "/whatsapp-qr/state" && req.method() === "GET") {
        if (failRead) return route.fulfill({ status: 503 });
        const qr = phone || preparing ? null : currentQr;
        preparing = false;
        return route.fulfill({ json: { configured: true, connected: Boolean(phone), forwarding: Boolean(phone), canDisconnect: true,
          qr, recovering: false, remoteLogoutUncertain: false } });
      }
      if (url.pathname === "/whatsapp-qr/disconnect" && req.method() === "POST") {
        posts++; phone = null; preparing = true;
        currentQr = posts === 1 ? png : nextPng;
        return dropAcknowledgement ? route.abort("failed") : route.fulfill({ status: 202, json: { accepted: true } });
      }
      return route.fulfill({ status: 405 });
    }
    if (url.origin === "http://127.0.0.1:8000" && url.pathname.startsWith("/api/v1/")) {
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204 });
      if (req.method() !== "GET") { writes.push(url.pathname); return route.fulfill({ status: 405 }); }
      if (url.pathname.endsWith("/orders/printing/pending")) return route.fulfill({ json: { branch_id: id, items: [], next_after_order_id: null } });
      if (url.pathname.endsWith("/context")) return route.fulfill({ json: { role, roles: [role],
        business: { id, name: tenant, slug: "local", modules: { pos: true } },
        branches: [{ id, name: tenant, active: true, business_id: id }] } });
      if (url.pathname.endsWith(`/branches/${id}/agent`)) return route.fulfill({ json: {
        version: 1, branch_id: id, name: "Agente de prueba", images: [], menu_pdf: null, yape_qr_url: null,
      } });
      return route.fulfill({ json: [] });
    }
    if (url.origin === origin && req.method() === "GET") return route.continue();
    return route.abort();
  });
  await page.clock.install();
  await page.goto("/agente-whatsapp");
  const agent = page.getByRole("heading", { name: "Agente de WhatsApp", exact: true });
  if (role === "owner") await expect(agent).toBeVisible();
  return {
    scan: (number: string) => { expect(phone).toBeNull(); phone = number; },
    phone: () => phone, posts: () => posts, writes, setOffline: () => { failRead = true; },
    loseAcknowledgement: () => { dropAcknowledgement = true; },
    rotateQr: () => { currentQr = nextPng; },
  };
}

async function disconnect(page: Page) {
  await page.getByRole("button", { name: "Desconectar WhatsApp", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Desconectar WhatsApp" }).getByRole("button", { name: "Desconectar", exact: true }).click();
}

async function expectVerifiedQr(page: Page, src: string) {
  const image = page.getByRole("img", { name: /QR para vincular/ });
  await expect(async () => {
    await page.clock.runFor(2500);
    await expect(image).toHaveAttribute("src", src, { timeout: 120 });
  }).toPass({ intervals: [50], timeout: 8000 });
}

async function pollUntilText(page: Page, text: string) {
  await expect(async () => {
    await page.clock.runFor(2500);
    await expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 120 });
  }).toPass({ intervals: [50], timeout: 8000 });
}

test("disconnects, scans B and A again, keeping a second account and draft profile isolated", async ({ page, browser, baseURL }) => {
  test.skip(baseURL !== origin);
  const otherPage = await browser.newPage({ baseURL });
  try {
    const local = await localAccount(page, 101);
    const other = await localAccount(otherPage, 202);
    const active = "WhatsApp conectado. Agente activo.";
    await expect(page.getByText(active)).toBeVisible();
    await expect(otherPage.getByText(active)).toBeVisible();
    for (const [number, code] of [["B", png], ["A", nextPng]]) {
      await disconnect(page);
      await expectVerifiedQr(page, code);
      local.scan(number);
      await pollUntilText(page, active);
      await expect(page.getByRole("img", { name: /QR para vincular/ })).toHaveCount(0);
    }
    expect(local.posts()).toBe(2);
    expect(other.posts()).toBe(0);
    expect(other.phone()).toBe("C");
    expect(local.writes).toEqual([]);
    await page.getByLabel("Nombre (opcional)").fill("Borrador del local");
    const menu = page.getByRole("button", { name: "Abrir menú" });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("link", { name: "Menú", exact: true }).click();
    const unsaved = page.getByRole("alertdialog", { name: "Tienes cambios sin guardar" });
    await unsaved.getByRole("button", { name: "Seguir editando" }).click();
    await expect(page.getByLabel("Nombre (opcional)")).toHaveValue("Borrador del local");
  } finally {
    await otherPage.close();
  }
});

test("reconciles a lost acknowledgement with a read and clears an unavailable QR", async ({ page, baseURL }) => {
  test.skip(baseURL !== origin);
  const local = await localAccount(page, 101);
  local.loseAcknowledgement();
  await disconnect(page);
  await expectVerifiedQr(page, png);
  await expect(page.getByText(/No se pudo confirmar la desconexión/)).toBeVisible();
  local.setOffline();
  await pollUntilText(page, "No se pudo consultar el estado de WhatsApp.");
  await expect(page.getByRole("img", { name: /QR para vincular/ })).toHaveCount(0);
  expect(local.posts()).toBe(1);
});

test("waits for a different QR even after the gateway returns the same one", async ({ page, baseURL }) => {
  test.skip(baseURL !== origin);
  const local = await localAccount(page, 101);
  await disconnect(page);
  const image = page.getByRole("img", { name: /QR para vincular/ });
  await expectVerifiedQr(page, png);
  await page.getByRole("button", { name: "Esperar otro QR" }).click();
  await expect(page.getByText("Esperando un nuevo QR del local…")).toBeVisible();
  await expect(image).toHaveCount(0);
  local.rotateQr();
  await expectVerifiedQr(page, nextPng);
  expect(local.posts()).toBe(1);
});

test("revalidates a recently verified QR when returning from another POS screen", async ({ page, baseURL }) => {
  test.skip(baseURL !== origin);
  const local = await localAccount(page, 101);
  await disconnect(page);
  await expectVerifiedQr(page, png);
  const menu = page.getByRole("button", { name: "Abrir menú" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Menú", exact: true }).click();
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Agente de WhatsApp", exact: true }).click();
  await expect(page.getByRole("img", { name: /QR para vincular/ })).toHaveAttribute("src", png);
  expect(local.posts()).toBe(1);
});
