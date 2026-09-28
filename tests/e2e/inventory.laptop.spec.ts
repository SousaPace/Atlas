import { devices, expect, test } from "@playwright/test";
import { login } from "./helpers";

// Seed: DRAFT "Inventario Septiembre 2026" with DC01 (counter monta1) and AD20 ALMACÉN FG
// (counter almacen1, auditor calidad1, validator admin). LOAD-000002 = 400 pcs in warehouse.

test("monthly blind inventory: open, blind count, close counting, audit", async ({
  page,
  browser,
}) => {
  // 1. ADMIN opens counting (takes the ATLAS cut-off)
  await login(page, "admin");
  await page.goto("/admin/inventario-fisico");
  await page.getByRole("link", { name: "Inventario Septiembre 2026" }).click();
  await page.getByRole("button", { name: /ABRIR CONTEO/ }).click();
  await page.getByRole("button", { name: "Sí, continuar" }).click();
  await expect(page.getByText(/Conteo abierto · creada/)).toBeVisible();
  const campaignUrl = page.url();

  // 2. WAREHOUSE user assigned as COUNTER counts on a phone, blind
  const phone = await (await browser.newContext({ ...devices["Pixel 5"] })).newPage();
  await login(phone, "almacen1");
  await phone.getByRole("link", { name: "INVENTARIO FÍSICO" }).click();
  await phone.waitForURL(/\/inventario$/);
  const card = phone.locator("section", { hasText: "AD20" });
  await card.getByRole("link", { name: "CONTAR" }).click();
  await phone.waitForURL(/\/inventario\/contar\//);
  await expect(phone.getByText(/CONTEO CIEGO/)).toBeVisible();
  await phone.fill("#scan", "LOAD-000002");
  await phone.keyboard.press("Enter");
  await expect(phone.getByText("AL-7710-D · Brida simple")).toBeVisible();
  await expect(phone.locator("main")).not.toContainText("400"); // system quantity never shown
  await phone.getByLabel("Piezas contadas físicamente").fill("390");
  await phone.getByRole("button", { name: "GUARDAR" }).click();
  await expect(phone.getByText("Guardado: LOAD-000002 — 390 pzs")).toBeVisible();
  await expect(phone.locator("main")).not.toContainText("400");
  // the counter cannot open the reconciliation of the location they counted
  const clid = /contar\/([0-9a-f-]{36})/.exec(phone.url())![1];
  await phone.goto(`/inventario/conciliar/${clid}`);
  await expect(phone.getByText(/No puedes ver la conciliación de esta localización/)).toBeVisible();

  // 3. ADMIN closes counting
  await page.goto(campaignUrl);
  await page.getByRole("button", { name: /CERRAR CONTEO/ }).click();
  await page.getByRole("button", { name: "Sí, continuar" }).click();
  await expect(page.getByText(/Conciliación · creada/)).toBeVisible();

  // 4. QUALITY user assigned as AUDITOR sees system vs physical and resolves the line
  const qa = await (await browser.newContext()).newPage();
  await login(qa, "calidad1");
  await qa.goto(`/inventario/conciliar/${clid}`);
  const row = qa.locator("tr", { hasText: "LOAD-000002" });
  await expect(row).toContainText("400");
  await expect(row).toContainText("390");
  await expect(row).toContainText("-10");
  await expect(row).toContainText("Faltante");
  await row.getByRole("button", { name: "Conciliar" }).click();
  await qa.getByPlaceholder("Nota (obligatoria)").fill("Recontado: faltan 10, se investiga");
  await row.getByRole("button", { name: "Guardar conciliación" }).click();
  await expect(qa.getByText("Conciliación registrada.")).toBeVisible();
  await expect(qa.locator("tr", { hasText: "LOAD-000002" })).toContainText("Recontado: faltan 10");

  // 5. VALIDATOR cannot validate while other lines of AD20 remain unreviewed
  const validator = await (await browser.newContext()).newPage();
  await login(validator, "admin");
  await validator.goto(`/inventario/conciliar/${clid}`);
  await expect(validator.getByRole("button", { name: "VALIDAR LOCALIZACIÓN" })).toBeDisabled();
});
