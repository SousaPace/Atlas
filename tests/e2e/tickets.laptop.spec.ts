import { expect, test } from "@playwright/test";
import { login, sql } from "./helpers";

test("CC creates a load and prints its 100×150 ticket", async ({ page }) => {
  await login(page, "cc1");
  await page.goto("/tickets/nuevo");
  await page.getByLabel(/Shop Order/).fill("SO-777");
  await page.keyboard.press("Enter"); // scanner Enter jumps to part number, does not submit
  await expect(page.getByLabel(/Número de parte/)).toBeFocused();
  await page.getByLabel(/Número de parte/).fill("al-4471-a"); // scanner may send lowercase
  await expect(
    page.getByText("Ruta vigente: 100 → 200 → 300A → 325C → 381 → 900 → Pre-almacén → Almacén"),
  ).toBeVisible();
  await page.keyboard.press("Enter"); // jumps to quantity, does not submit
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

test("reprint requires a reason and is audited as TICKET_REPRINT (BR-27)", async ({ page }) => {
  await login(page, "admin");
  await page.goto("/tickets/LOAD-000002"); // printed once by the seed
  await expect(page.getByText(/es una REIMPRESIÓN/)).toBeVisible();
  await page.evaluate(() => (window.print = () => {}));
  await page.getByRole("button", { name: "REIMPRIMIR" }).click();
  await expect(page.getByText("Escribe el motivo de la reimpresión.")).toBeVisible();
  await page.getByLabel(/Motivo de la reimpresión/).fill("Etiqueta dañada");
  await page.getByRole("button", { name: "REIMPRIMIR" }).click();
  await expect(page.getByText("Impresión registrada.")).toBeVisible();
  const rows = await sql<{ action: string; reason: string }>(
    `SELECT action, metadata->'print'->>'reason' AS reason FROM audit_log
      WHERE action = 'TICKET_REPRINT' AND metadata->>'code' = 'LOAD-000002'`,
  );
  expect(rows).toEqual([{ action: "TICKET_REPRINT", reason: "Etiqueta dañada" }]);
  expect(
    (await sql("SELECT count(*)::int AS n FROM load WHERE code LIKE 'LOAD-000002%'"))[0].n,
  ).toBe(1);
});

test("warehouse prints returns but not production loads (BR-27)", async ({ page }) => {
  await login(page, "almacen1");
  await page.goto("/tickets/LOAD-000011");
  await expect(page.getByText(/Tu rol no imprime el ticket de LOAD-000011/)).toBeVisible();
  await page.goto("/tickets/RETURN-LOAD-000001-R1");
  await expect(page.getByLabel("Ticket RETURN-LOAD-000001-R1")).toBeVisible();
});
