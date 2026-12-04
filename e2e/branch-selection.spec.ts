import { expect, test, type Page } from "@playwright/test";

test("keeps live tabs in their own branches and restores the last choice on a new device", async ({ browser, context, page }) => {
  const branches = [{ id: 2, name: "La tiendita" }, { id: 1, name: "Sucursal principal" }];
  let preferred = 1;
  const catalogReads = new Map<Page, string | undefined>();
  async function setup(tab: Page) {
    await tab.addInitScript(() => localStorage.setItem("impulsa.authMode", "dev"));
    await tab.route("**/api/v1/**", async route => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/context")) return route.fulfill({ json: {
        business: { id: 1, name: "Panpo", modules: { pos: true, cash: true } }, role: "owner", branches,
        preferred_branch_id: preferred,
      } });
      if (pathname.endsWith("/context/preferred-branch/2") && route.request().method() === "PUT") {
        preferred = 2;
        return route.fulfill({ status: 204 });
      }
      if (pathname.endsWith("/catalog")) {
        const branchId = route.request().headers()["x-branch-id"];
        catalogReads.set(tab, branchId);
        return route.fulfill({ json: { branch: branches.find(item => item.id === Number(branchId)),
          categories: [], products: [], ingredients: [], modifier_groups: [], promotions: [] } });
      }
      const site = Number(route.request().headers()["x-branch-id"]);
      const register = { id: site * 10, name: `Caja de sede ${site}`, active: true, is_default: true };
      if (pathname.endsWith("/cash/registers")) return route.fulfill({ json: [register] });
      if (pathname.endsWith(`/cash/registers/${register.id}/cut-preview`)) return route.fulfill({
        json: { register, session_id: site * 100, version: site, pending_orders: [] },
      });
      if (pathname.endsWith(`/cash/registers/${register.id}/movements`) && route.request().method() === "POST") {
        return route.fulfill({ status: 201, json: { id: site * 1000, ...route.request().postDataJSON() } });
      }
      if (pathname.endsWith("/orders/printing/pending")) return route.fulfill({
        json: { branch_id: site, items: [], next_after_order_id: null },
      });
      return route.fulfill({ json: [] });
    });
    await tab.goto("/catalogo");
    await expect.poll(() => catalogReads.has(tab)).toBe(true);
  }
  await setup(page);
  const second = await context.newPage();
  await setup(second);
  expect(catalogReads.get(second)).toBe("1");
  const menu = second.getByRole("button", { name: "Abrir menú" });
  if (await menu.isVisible()) await menu.click();
  await second.getByRole("combobox", { name: "Sucursal", exact: true }).selectOption("2");
  await expect.poll(() => catalogReads.get(second)).toBe("2");
  catalogReads.delete(page);
  await page.reload();
  await expect.poll(() => catalogReads.get(page)).toBe("1");

  async function recordIncome(tab: Page, site: number) {
    await tab.bringToFront();
    await tab.goto("/caja");
    await tab.getByRole("tab", { name: "Entradas y retiros de efectivo" }).click();
    await tab.getByRole("button", { name: "Agregar movimiento" }).click();
    const dialog = tab.getByRole("dialog", { name: "Agrega un movimiento" });
    await expect(dialog.getByRole("combobox", { name: "Caja", exact: true })).toHaveValue(String(site * 10));
    await dialog.getByLabel("Cantidad").fill(String(site * 5));
    await dialog.getByLabel("Motivo").fill(`Cambio de sede ${site}`);
    const [request] = await Promise.all([
      tab.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/movements")),
      dialog.getByRole("button", { name: "Confirmar" }).click(),
    ]);
    expect(new URL(request.url()).pathname).toBe(`/api/v1/cash/registers/${site * 10}/movements`);
    expect(request.headers()).toMatchObject({ "x-business-id": "1", "x-branch-id": String(site) });
    expect(request.postDataJSON()).toEqual({ movement_type: "income", amount: site * 5,
      note: `Cambio de sede ${site}`, expected_session_id: site * 100, expected_version: site });
    await expect(tab.getByText("Movimiento de efectivo registrado.", { exact: true })).toBeVisible();
    return request.headers()["idempotency-key"];
  }
  const keys = [await recordIncome(page, 1), await recordIncome(second, 2)];
  expect(keys.every(Boolean)).toBe(true);
  expect(new Set(keys).size).toBe(2);

  const otherDevice = await browser.newContext({ baseURL: "http://127.0.0.1:5175" });
  try {
    const restored = await otherDevice.newPage();
    await setup(restored);
    expect(catalogReads.get(restored)).toBe("2");
  } finally {
    await otherDevice.close();
  }
});
