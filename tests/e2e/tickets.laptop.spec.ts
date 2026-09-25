import { expect, test } from "@playwright/test";
import { login, sql } from "./helpers";

test("CC creates a load and prints its 100×150 ticket", async ({ page }) => {
  await login(page, "cc1");
  await page.goto("/tickets/nuevo");
  await page.getByLabel("Número de parte").selectOption("AL-4471-A");
  await expect(
    page.getByText("Ruta vigente: 100 → 150 → 200 → 300 → 400 → 900 → Almacén"),
  ).toBeVisible();
  await page.getByLabel(/Shop Order/).fill("SO-777");
  await page.keyboard.press("Enter"); // scanner Enter jumps to quantity, does not submit
  await expect(page.getByLabel(/Cantidad inicial/)).toBeFocused();
  await page.getByLabel(/Cantidad inicial/).fill("175");
  await page.getByRole("button", { name: "CREAR CARGA Y TICKET" }).click();
  await page.waitForURL(/\/tickets\/LOAD-\d{6}\?nueva=1/);
  const code = /LOAD-\d{6}/.exec(page.url())![0];

  const label = page.getByLabel(`Ticket ${code}`);
  await expect(label).toContainText("SO-777");
  await expect(label).not.toContainText("SO SO-777");
  await expect(label).toContainText("PN AL-4471-A");
  await expect(label).toContainText("Impreso por Carlos Ruiz");
  await expect(label).not.toContainText("175"); // quantity is never printed
  await expect(label.locator("svg")).toHaveCount(2); // QR + Code 128
  const box = await label.boundingBox();
  expect(Math.round((box!.width / box!.height) * 100) / 100).toBe(0.67); // 100 × 150 mm portrait

  await page.evaluate(() => (window.print = () => {}));
  await page.getByRole("button", { name: "IMPRIMIR" }).click();
  await expect(page.getByText("Impresión registrada.")).toBeVisible();
  const ev = await sql(
    "SELECT payload FROM load_event e JOIN load l ON l.id = e.load_id WHERE l.code = $1 AND type = 'TICKET_PRINTED'",
    [code],
  );
  expect(ev).toHaveLength(1);

  const zpl = await page.request.get(`/api/tickets/${code}/zpl`);
  expect(zpl.status()).toBe(200);
  const body = await zpl.text();
  expect(body).toMatch(/^\^XA/);
  expect(body).toContain(`^FD${code}^FS`);
});

test("ZPL endpoint requires permission", async ({ page }) => {
  await login(page, "monta1");
  const res = await page.request.get("/api/tickets/LOAD-000001/zpl");
  expect(res.status()).toBe(403);
});
