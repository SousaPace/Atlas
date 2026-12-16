import { expect, test } from "@playwright/test";
import { act, expectRegistered, login, scan, sql } from "./helpers";

// Seed (phase 5): LOAD-000016 (60) and LOAD-000017 (45), AL-9902-E at 100, unvalidated.
// LOAD-000015 AL-5520-B at 300A (100 and 200 completed). LOAD-000011 AL-5520-B.

test("forklift links two loads: destination keeps its id with -m1; genealogy recorded", async ({
  page,
}) => {
  await login(page, "monta1");
  await page.getByRole("link", { name: "ENLAZAR CARGAS" }).click();
  await page.waitForURL(/\/piso\/enlace$/);
  await page.fill("#scan", "LOAD-000016");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Origen (A)")).toBeVisible();
  await page.getByLabel("Piezas que pasan a la carga destino").fill("20");
  await page.getByRole("button", { name: "SIGUIENTE: ESCANEAR DESTINO" }).click();
  await page.fill("#scan", "LOAD-000017");
  await page.keyboard.press("Enter");
  await expect(
    page.getByText(/Pasar 20 piezas de LOAD-000016 \(queda 40\) a LOAD-000017 \(quedará 65\)/),
  ).toBeVisible();
  await page.getByRole("button", { name: "CONFIRMAR ENLACE" }).click();
  await expect(
    page.getByText("LOAD-000017-m1 ahora tiene 65 piezas. LOAD-000016 conserva 40."),
  ).toBeVisible();
  const rows = await sql<{ kind: string; quantity: number }>(
    `SELECT ll.kind::text AS kind, ll.quantity FROM load_lineage ll JOIN load c ON c.id = ll.child_load_id WHERE c.code = 'LOAD-000017'`,
  );
  expect(rows).toEqual([{ kind: "MERGE", quantity: 20 }]);
});

test("link rejects different part numbers with a clear message", async ({ page }) => {
  await login(page, "monta1");
  await page.goto("/piso/enlace");
  await page.waitForURL(/\/piso\/enlace$/);
  await page.fill("#scan", "LOAD-000016");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "SIGUIENTE: ESCANEAR DESTINO" }).click();
  await page.fill("#scan", "LOAD-000011");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "CONFIRMAR ENLACE" }).click();
  await expect(page.getByText(/No se pueden enlazar números de parte distintos/)).toBeVisible();
});

test("Admin sends part of a load to rework: child LOAD-…-R2 is created (BR-55)", async ({
  page,
}) => {
  await login(page, "admin");
  await scan(page, "LOAD-000015");
  await page.getByRole("button", { name: "MANDAR A RETRABAJO" }).click();
  await page.getByLabel(/Cantidad a retrabajar/).fill("20");
  await page.getByLabel("Proceso al que regresa").selectOption({ label: "200 trim (troquel)" });
  await page.getByLabel("Motivo del retrabajo").selectOption({ label: "Rebaba" });
  await expect(page.getByText(/CARGA HIJA nueva/)).toBeVisible();
  await page.getByRole("button", { name: "CONFIRMAR", exact: true }).click();
  await expect(page.getByText("Carga hija LOAD-000015-R2 creada")).toBeVisible();
  await scan(page, "LOAD-000015-R2");
  // status badge in the load header
  await expect(page.locator("main section").first()).toContainText("RETRABAJO");
});

test("Cycle Counter cannot declare scrap; Admin can (BR-55)", async ({ page, browser }) => {
  await login(page, "cc1");
  await scan(page, "LOAD-000011");
  await expect(page.getByRole("button", { name: "REGISTRAR SCRAP" })).toHaveCount(0);
  const qa = await (await browser.newContext(test.info().project.use)).newPage();
  await login(qa, "admin");
  await scan(qa, "LOAD-000011");
  await act(qa, "REGISTRAR SCRAP", {
    "Piezas a scrap (máx. 300)": "5",
    "Motivo del scrap": "Porosidad",
  });
  await expectRegistered(qa);
  await expect(qa.getByText("295", { exact: true })).toBeVisible();
});

test("return disposition RESTOCK sends the return load to the warehouse entry", async ({
  page,
}) => {
  await login(page, "almacen1"); // BR-55: Warehouse and Admin decide returns
  await scan(page, "RETURN-LOAD-000001-R1");
  await act(page, "DEVOLUCIÓN: REGRESAR A INVENTARIO", {
    "Nota de resolución": "Material OK tras inspección",
  });
  await expectRegistered(page);
  await expect(
    page.getByText("Ruta terminada: falta confirmar su entrada a almacén."),
  ).toBeVisible();
});
