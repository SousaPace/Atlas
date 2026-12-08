import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return file.suggestedFilename();
}

test("inventory, activity and statistics download as Excel with the screen's filters", async ({
  page,
}) => {
  await login(page, "admin");

  await page.goto("/admin/inventario?pn=AL-7710-D");
  const inv = page.getByRole("link", { name: "Descargar Excel" });
  await expect(inv).toHaveAttribute("href", "/api/export/inventario?pn=AL-7710-D");
  expect(await download(page, () => inv.click())).toMatch(/^inventario-.*\.xlsx$/);

  await page.goto("/admin");
  expect(
    await download(page, () =>
      page.getByRole("form", { name: "Descargar actividad en Excel" }).getByRole("button").click(),
    ),
  ).toMatch(/^actividad-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx$/);

  await page.goto("/admin/estadisticas?r=7d&tab=perdidas");
  await page.getByText("Descargar Excel").click();
  await expect(page.getByRole("checkbox", { name: "Resumen ejecutivo" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Pérdidas" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Usuarios" }).check();
  expect(
    await download(page, () =>
      page.getByRole("button", { name: "Descargar", exact: true }).click(),
    ),
  ).toMatch(/^estadisticas-.*\.xlsx$/);
});

test("read-only administrator: sees everything, downloads, changes nothing", async ({ page }) => {
  await login(page, "consulta1");
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByText(/Solo lectura: puedes consultar y descargar/)).toBeVisible();

  await page.goto("/admin/cargas/LOAD-000004");
  await expect(page.getByRole("heading", { name: "Historial (inmutable)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Acciones de administrador" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /LIBERAR HOLD/ })).toHaveCount(0);
  expect(
    await download(page, () => page.getByRole("link", { name: "Descargar Excel" }).click()),
  ).toBe("historial-LOAD-000004.xlsx");

  await page.goto("/admin/configuracion");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Crear|Guardar|Programar)/ })).toHaveCount(0);

  await page.goto("/admin/estadisticas");
  await expect(page.getByRole("heading", { name: "Resumen ejecutivo" })).toBeVisible();

  // The floor has nothing for this role either.
  await page.goto("/tickets/nuevo");
  await expect(page).not.toHaveURL(/\/tickets\/nuevo$/);
});
