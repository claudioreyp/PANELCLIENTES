import { test, expect, type Page } from "@playwright/test";
import QRCode from "qrcode";

const apiBase = "http://127.0.0.1:8009/api/v1";
const headers = { "X-Dev-Auth": "isolated-agent-e2e-only", "X-Dev-Role": "owner", "X-Dev-User": "isolated-owner", "X-Business-Id": "1", "X-Branch-Id": "1" };
test.beforeEach(async ({ context, baseURL }) => {
  test.skip(baseURL !== "http://127.0.0.1:5176", "Requires the disposable API and dedicated agent config");
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["http://127.0.0.1:5176", "http://127.0.0.1:8009"].includes(url.origin) || ["data:", "blob:"].includes(url.protocol)) await route.continue();
    else await route.abort();
  });
  await context.addInitScript(() => { localStorage.setItem("impulsa.authMode", "dev"); localStorage.setItem("impulsa.businessId", "1"); localStorage.setItem("impulsa.branchId", "1"); });
});

async function screenshot(page: Page, path: string) {
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path, fullPage: true });
}

test("pairs a second browser, switches workers by PIN and revokes access", async ({ page, browser }, info) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/configuracion/miembros");
  await page.getByRole("button", { name: "Vincular dispositivo", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Vincular dispositivo", exact: true });
  await expect(dialog.getByAltText("Código QR para vincular dispositivo")).toBeVisible();
  const url = await dialog.getByLabel("Enlace de vinculación").inputValue();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:5176\/activar-dispositivo#token=/);
  // Do not retain a usable enrollment secret in screenshot artifacts.
  await dialog.screenshot({ path: info.outputPath("pairing.png"), mask: [dialog.getByLabel("Enlace de vinculación"), dialog.getByAltText("Código QR para vincular dispositivo")] });
  const { isMobile, hasTouch, deviceScaleFactor, userAgent } = info.project.use;
  const second = await browser.newContext({
    viewport: page.viewportSize()!, isMobile, hasTouch, deviceScaleFactor, userAgent,
    baseURL: "http://127.0.0.1:5176",
  });
  second.setDefaultTimeout(8000);
  try {
    const device = await second.newPage(); device.on("pageerror", (error) => errors.push(error.message));
    await device.goto(url);
    await expect(device.getByText("Este dispositivo quedará vinculado a Sucursal de prueba.")).toBeVisible();
    const name = `Tablet ${info.project.name}`;
    await device.getByLabel("Nombre del dispositivo").fill(name);
    await device.getByRole("button", { name: "Activar", exact: true }).click();
    await expect(device.getByRole("heading", { name: "Ingresa tu PIN de miembro" })).toBeVisible();
    await expect(dialog.getByText(/Dispositivo vinculado/)).toBeVisible();
    await dialog.getByRole("button", { name: "Confirmar", exact: true }).click();
    const pad = device.getByRole("group", { name: "Teclado PIN de cuatro dígitos" });
    await pad.press("8"); await pad.press("0");
    await screenshot(device, info.outputPath("pin.png"));
    await pad.press("Escape");
    await expect(device.getByRole("status", { name: "0 de 4 dígitos ingresados" })).toBeVisible();
    for (const digit of "8062") await pad.press(digit);
    await expect(device).toHaveURL(/\/pedidos$/);
    const cookies = await second.cookies(apiBase);
    expect(cookies.filter((cookie) => cookie.name.startsWith("pos_")).every((cookie) => cookie.httpOnly)).toBe(true);
    expect(await device.evaluate(() => JSON.stringify(localStorage))).not.toContain("8062");
    expect((await second.request.get(`${apiBase}/settings/branches/1/agent`)).status()).toBe(403);
    const compact = await device.evaluate(() => window.matchMedia("(max-width: 900px)").matches);
    if (compact) {
      await device.getByRole("button", { name: "Abrir menú" }).click();
      await expect(device.getByRole("dialog", { name: "Menú principal" })).toBeVisible();
    }
    const logout = device.getByRole("button", { name: "Salir", exact: true });
    await expect(logout).toBeInViewport();
    await logout.click();
    await expect(device).toHaveURL(/\/acceso-pin$/);
    for (const digit of "7149") await device.getByRole("group", { name: /Teclado PIN/ }).press(digit);
    await expect(device).toHaveURL("http://127.0.0.1:5176/");
    expect((await second.request.get(`${apiBase}/settings/branches/1/agent`)).status()).toBe(200);
    await page.getByRole("button", { name: `Revocar ${name}` }).click();
    await page.getByRole("alertdialog", { name: `Revocar «${name}»` }).getByRole("button", { name: "Revocar", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect((await second.request.get(`${apiBase}/settings/branches/1/agent`)).status()).toBe(401);
    await device.bringToFront();
    await device.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(device).toHaveURL(/\/login$/);
    await expect(device.getByLabel("Correo electrónico")).toBeVisible();
    await expect(device.getByRole("group", { name: /Teclado PIN/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await second.close(); }
});

test("creates a worker, changes roles and register, and removes access", async ({ page }, info) => {
  await page.goto("/configuracion/miembros");
  await page.getByRole("button", { name: "Nuevo miembro" }).click();
  const drawer = page.getByRole("dialog", { name: "Agrega un miembro" });
  const save = drawer.getByRole("button", { name: "Agregar miembro", exact: true });
  const name = `Equipo ${info.project.name}`;
  await drawer.getByLabel("Nombre(s)", { exact: true }).fill(name);
  await drawer.getByLabel("Apellidos", { exact: true }).fill("Verificación");
  await drawer.getByRole("button", { name: "Agregar PIN" }).click();
  const digits = drawer.getByRole("group", { name: "PIN del miembro" });
  for (const digit of "8062") await digits.press(digit);
  await digits.press("Enter");
  await save.click();
  await expect(drawer.getByRole("alert")).toContainText(/PIN.*en uso/);
  await expect(drawer.getByLabel("Nombre(s)", { exact: true })).toHaveValue(name);
  await drawer.getByRole("button", { name: "Editar PIN" }).click();
  await drawer.getByRole("button", { name: "Limpiar PIN" }).click();
  for (const digit of "2501") await digits.press(digit);
  await digits.press("Enter");
  await save.click();
  await expect(drawer).toBeHidden();
  const row = page.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("Sin roles");
  await row.getByRole("button", { name: "Abrir acciones" }).click();
  await row.getByRole("menuitem", { name: "Editar" }).click();
  const edit = page.getByRole("dialog", { name: "Editar miembro" });
  await edit.getByRole("checkbox", { name: /Cocinero/ }).check();
  await expect(edit.getByRole("group", { name: "Cajas asignadas" })).toHaveCount(0);
  await edit.getByRole("checkbox", { name: /Mesero/ }).check();
  await expect(edit.getByRole("button", { name: "Guardar cambios" })).toBeDisabled();
  await edit.getByRole("checkbox", { name: "Caja terraza" }).check();
  await screenshot(page, info.outputPath("member-roles.png"));
  await edit.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(row).toContainText("Mesero");
  await row.getByRole("button", { name: "Abrir acciones" }).click();
  await row.getByRole("menuitem", { name: "Eliminar" }).click();
  await page.getByRole("alertdialog", { name: /Eliminar miembro/ }).getByRole("button", { name: "Eliminar" }).click();
  await expect(row).toHaveCount(0);
});

test("updates profile, crops multiple menus, preserves full Yape QR and recovers map errors", async ({ page, request }, info) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  // Reset only this disposable test tenant's agent images between viewport runs.
  let profile = await (await request.get(`${apiBase}/settings/branches/1/agent`, { headers })).json();
  for (const image of profile.images) {
    profile = await (await request.delete(`${apiBase}/settings/branches/1/agent/images/${image.id}`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, data: { expected_version: profile.version } })).json();
  }
  await page.goto("/configuracion/agente");
  await page.getByLabel("Nombre (opcional)").fill(`Ana ${info.project.name} ${Date.now().toString().slice(-5)}`);
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByText("Los cambios se guardaron correctamente.")).toBeVisible();
  const qr = await QRCode.toBuffer("isolated-image-fixture-not-a-payment", { margin: 4 });
  const menu = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = 360; canvas.height = 540;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff"; context.fillRect(0, 0, 360, 540);
    context.fillStyle = "#25824f"; context.fillRect(0, 0, 360, 140);
    context.fillStyle = "#fff"; context.font = "24px sans-serif"; context.fillText("CARTA DE PRUEBA", 30, 80);
    context.fillStyle = "#262626"; context.font = "18px sans-serif";
    context.fillText("Datos aislados", 30, 200); context.fillText("Imagen vertical de prueba", 30, 250);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  for (let index = 0; index < 2; index++) {
    await page.getByLabel("Archivo del agente").setInputFiles({ name: "menu.png", mimeType: "image/png", buffer: menu });
    const crop = page.getByRole("dialog", { name: "Recortar imagen del menú" });
    await expect(crop.getByRole("button", { name: "Guardar", exact: true })).toBeEnabled();
    await crop.getByRole("button", { name: "Aumentar zoom" }).click();
    if (index === 0) await screenshot(page, info.outputPath("menu-crop.png"));
    await crop.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(crop).toHaveCount(0);
  }
  await expect(page.locator(".agent-gallery > li")).toHaveCount(2);
  for (const image of await page.locator(".agent-gallery-preview img").all()) {
    await expect(image).toBeVisible();
    expect(await image.evaluate((node) => node.getBoundingClientRect().height <= node.parentElement!.getBoundingClientRect().height)).toBe(true);
    expect(await image.evaluate((node) => (node as HTMLImageElement).naturalWidth < (node as HTMLImageElement).naturalHeight)).toBe(true);
  }
  await page.getByRole("button", { name: "Subir imagen 2" }).click();
  await expect(page.getByRole("button", { name: "Subir imagen 2" })).toBeEnabled();
  await screenshot(page, info.outputPath("menu-gallery.png"));
  await page.getByLabel("Número de Yape", { exact: true }).fill("999888777");
  await page.getByLabel("Nombre del titular").fill(`Titular prueba ${info.project.name}`);
  await page.getByRole("button", { name: /Subir QR de Yape|Reemplazar QR/ }).click();
  await page.getByLabel("Archivo del agente").setInputFiles({ name: "qr.png", mimeType: "image/png", buffer: qr });
  const preview = page.getByRole("dialog", { name: "QR de Yape", exact: true });
  await expect(preview.getByRole("slider")).toHaveCount(0);
  await preview.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByAltText("QR de Yape guardado")).toBeVisible();
  await expect(page.getByLabel("Nombre del titular")).toHaveValue(`Titular prueba ${info.project.name}`);
  await page.getByRole("button", { name: "Guardar datos de Yape", exact: true }).click();
  await expect(page.getByRole("button", { name: "Guardar datos de Yape", exact: true })).toBeDisabled();
  const credential = await request.post(`${apiBase}/admin/integration-credentials`, {
    headers: { ...headers, "X-Dev-Role": "superadmin" }, data: { branch_id: 1, name: "Prueba contexto aislada", scopes: ["menu:read"] },
  });
  expect(credential.status()).toBe(201);
  const integrationAuth = { Authorization: `Bearer ${(await credential.json()).token}` };
  const context = await (await request.get(`${apiBase}/integrations/context`, { headers: integrationAuth })).json();
  expect(context.payments.yape.number).toBe("999888777");
  expect(context.payments.yape.recipient_name).toBe(`Titular prueba ${info.project.name}`);
  expect(await (await request.get(`${apiBase}/integrations/context/yape-qr`, { headers: integrationAuth })).body()).toEqual(qr);
  const admin = await (await request.get(`${apiBase}/admin/branches/1/agent-context`, { headers: { ...headers, "X-Dev-Role": "superadmin" } })).json();
  expect(admin.payments).toEqual(context.payments);
  await screenshot(page, info.outputPath("yape-qr.png"));
  await page.getByRole("heading", { name: "Perfil del agente", exact: true }).scrollIntoViewIfNeeded();
  await screenshot(page, info.outputPath("agent-profile.png"));
  await page.goto("/configuracion/sucursal");
  await page.getByRole("button", { name: /Agregar ubicación|Cambiar ubicación/, exact: true }).click();
  const map = page.getByRole("dialog", { name: /ubicación/ });
  await expect(map.getByText(/Falta configurar Google Maps/)).toBeVisible();
  await map.getByRole("button", { name: "Reintentar", exact: true }).click();
  await expect(map.getByText(/Falta configurar Google Maps/)).toBeVisible();
  await screenshot(page, info.outputPath("map-missing-key.png"));
  await map.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(errors).toEqual([]);
});
