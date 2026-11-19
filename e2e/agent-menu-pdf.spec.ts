import { test, expect } from "@playwright/test";

const apiBase = "http://127.0.0.1:8009/api/v1";
const headers = { "X-Dev-Auth": "isolated-agent-e2e-only", "X-Dev-Role": "owner", "X-Dev-User": "isolated-owner", "X-Business-Id": "1", "X-Branch-Id": "1" };
const path = "/settings/branches/1/agent";

function samplePdf() {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", "<< /Length 70 >>\nstream\nBT /F1 16 Tf 30 330 Td (CARTA DE PRUEBA - DATOS SINTETICOS) Tj ET\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  // Use an exact stream length so strict PDF readers accept the fixture.
  const stream = "BT /F1 16 Tf 30 330 Td (CARTA DE PRUEBA - DATOS SINTETICOS) Tj ET\n";
  objects[3] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`;
  let content = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(content)); content += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const start = Buffer.byteLength(content);
  content += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(content);
}

test("manages one private PDF without changing images or unsaved Yape details", async ({ page, context, request, baseURL }, info) => {
  test.skip(baseURL !== "http://127.0.0.1:5176", "Requires the disposable API and dedicated PDF config");
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (["http://127.0.0.1:5176", "http://127.0.0.1:8009"].includes(url.origin) || ["data:", "blob:"].includes(url.protocol)) await route.continue();
    else await route.abort();
  });
  await context.addInitScript(() => { localStorage.setItem("impulsa.authMode", "dev"); localStorage.setItem("impulsa.businessId", "1"); localStorage.setItem("impulsa.branchId", "1"); });
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  let profile = await (await request.get(apiBase + path, { headers })).json();
  if (profile.menu_pdf) profile = await (await request.delete(`${apiBase}${path}/menu-pdf?expected_version=${profile.version}`, { headers: { ...headers, "Idempotency-Key": crypto.randomUUID() } })).json();
  const beforeImages: { id: string; bytes: Buffer }[] = await Promise.all(profile.images.map(async (image: { id: string; url: string }) => {
    const savedImage = await request.get(new URL(image.url, "http://127.0.0.1:8009").href, { headers });
    expect(savedImage.status()).toBe(200);
    return { id: image.id, bytes: await savedImage.body() };
  }));
  const beforeYape = profile.yape_number;
  await page.goto("/configuracion/agente");
  const card = page.locator("section.agent-pdf-card");
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("pdf-empty.png"), fullPage: true });
  await page.getByLabel("Nombre (opcional)").fill("Borrador sin guardar");
  await page.getByLabel("Número de Yape", { exact: true }).fill("999111222");
  const file = samplePdf();
  const filename = "Carta-restaurante-de-prueba-con-un-nombre-largo-2026.pdf";
  await page.getByLabel("Archivo PDF de la carta").setInputFiles({ name: filename, mimeType: "application/pdf", buffer: file });
  await expect(card.getByText(filename, { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Guardar PDF", exact: true }).click();
  await expect(card.getByRole("button", { name: "Descargar PDF", exact: true })).toBeEnabled();
  await expect(page.getByLabel("Nombre (opcional)")).toHaveValue("Borrador sin guardar");
  await expect(page.getByLabel("Número de Yape", { exact: true })).toHaveValue("999111222");
  profile = await (await request.get(apiBase + path, { headers })).json();
  expect(profile.images.map((image: { id: string }) => image.id)).toEqual(beforeImages.map(image => image.id));
  for (const image of beforeImages) {
    const savedImage = await request.get(`${apiBase}${path}/images/${image.id}`, { headers });
    expect(savedImage.status()).toBe(200);
    expect(await savedImage.body()).toEqual(image.bytes);
  }
  expect(profile.yape_number).toBe(beforeYape);
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "Descargar PDF", exact: true }).click();
  expect((await download).suggestedFilename()).toBe(filename);
  const saved = await request.get(`${apiBase}${path}/menu-pdf`, { headers });
  expect(await saved.body()).toEqual(file);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("pdf-saved.png"), fullPage: true });
  await page.getByLabel("Archivo PDF de la carta").setInputFiles({ name: "reemplazo.pdf", mimeType: "application/pdf", buffer: file });
  await card.getByRole("button", { name: "Cancelar PDF", exact: true }).click();
  expect((await (await request.get(apiBase + path, { headers })).json()).menu_pdf.filename).toBe(filename);
  await card.getByRole("button", { name: "Eliminar PDF", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Eliminar carta PDF" }).getByRole("button", { name: "Eliminar PDF", exact: true }).click();
  await expect(card.getByRole("button", { name: "Cargar PDF", exact: true })).toBeEnabled();
  expect((await (await request.get(apiBase + path, { headers })).json()).menu_pdf).toBeNull();
  expect(errors).toEqual([]);
});
