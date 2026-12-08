import { expect, test } from "@playwright/test";
import { login, sql } from "./helpers";

test("configuration: product + route + scheduled price, reason, user; every change audited", async ({
  page,
}) => {
  await login(page, "admin");
  await page.getByRole("link", { name: "Configuración" }).click();
  await expect(page).toHaveURL(/\/admin\/configuracion$/);

  // New product with its initial price, then its first route.
  const create = page.locator("form").filter({ hasText: "Precio inicial" });
  await create.getByLabel(/Número de parte/).fill("AL-1234-Z");
  await create.getByLabel(/Descripción/).fill("Pieza de prueba");
  await create.getByLabel(/Precio inicial/).fill("10.5");
  await create.getByRole("button", { name: "Crear" }).click();
  // exact: the audit log below also shows the PN inside its JSON
  await expect(page.getByText("AL-1234-Z", { exact: true })).toBeVisible();
  await page.getByText("AL-1234-Z", { exact: true }).click(); // expand the row
  const row = page.locator("details").filter({ hasText: "AL-1234-Z" });
  page.once("dialog", (d) => d.accept());
  // One step per line: CODE routing_seq (the routing_seq 900 step requires Quality).
  await row.getByLabel(/Pasos en orden/).fill("100 100\n200 200\n900 900");
  await row.getByRole("button", { name: "Publicar nueva versión" }).click();
  await expect(row.getByText(/v1 \(vigente\) · 3 pasos/)).toBeVisible();

  // A future price (BR-36): the current one stays in force until then.
  await row.getByLabel("Nuevo precio *").fill("12");
  await row.getByLabel("Vigente desde").fill("2099-01-01");
  await row.getByRole("button", { name: "Programar precio" }).click();
  await expect(row.getByText("PROGRAMADO")).toBeVisible();
  await expect(row.getByText("EN VIGOR")).toBeVisible();

  // Reason catalog (BR-39).
  await page.getByRole("link", { name: "Motivos" }).click();
  const reason = page.locator("form").filter({ hasText: "Categoría" });
  await reason.getByLabel(/Código/).fill("FUGA");
  await reason.getByLabel(/^Motivo/).fill("Fuga de aire");
  await reason.getByRole("button", { name: "Crear" }).click();
  await expect(page.getByText("Fuga de aire", { exact: true })).toBeVisible();

  // Users (BR-37): create and deactivate with a reason.
  await page.getByRole("link", { name: "Usuarios" }).click();
  const user = page.locator("form").filter({ hasText: "Contraseña inicial" });
  await user.getByLabel(/Usuario/).fill("temporal1");
  await user.getByLabel(/Nombre/).fill("Temporal Uno");
  await user.getByLabel(/Contraseña inicial/).fill("clave-temporal");
  await user.getByRole("button", { name: "Crear" }).click();
  await page.getByText("Temporal Uno", { exact: true }).click();
  const urow = page.locator("details").filter({ hasText: "Temporal Uno" });
  page.once("dialog", (d) => d.accept());
  const deact = urow
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Desactivar" }) });
  await deact.getByLabel(/Motivo/).fill("Fin de contrato");
  await deact.getByRole("button", { name: "Desactivar" }).click();
  await expect(urow.getByText("Inactivo")).toBeVisible();

  const log = await sql<{ action: string }>(
    `SELECT action FROM audit_log WHERE action IN
       ('CREATE_PRODUCT','PUBLISH_ROUTE','SCHEDULE_PRICE','CREATE_REASON','CREATE_USER','DEACTIVATE_USER')
     ORDER BY id DESC LIMIT 6`,
  );
  expect(log.map((r) => r.action).sort()).toEqual(
    [
      "CREATE_PRODUCT",
      "CREATE_REASON",
      "CREATE_USER",
      "DEACTIVATE_USER",
      "PUBLISH_ROUTE",
      "SCHEDULE_PRICE",
    ].sort(),
  );
});
