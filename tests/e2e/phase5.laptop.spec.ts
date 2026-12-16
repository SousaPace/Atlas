import { expect, test } from "@playwright/test";
import { login, sql } from "./helpers";

test("warehouse ships part of a load; price is frozen and the rest stays in stock", async ({
  page,
}) => {
  await login(page, "almacen1");
  await page.goto("/embarques");
  await page.getByLabel("Cliente").fill("Cliente E2E");
  await page.getByRole("button", { name: "+ Nuevo embarque" }).click();
  await page.waitForURL(/\/embarques\/[0-9a-f-]{36}$/);
  await page.fill("#scan", "LOAD-000001");
  await page.keyboard.press("Enter");
  await page.getByLabel(/Piezas a embarcar/).fill("30");
  await expect(page.getByText(/Embarque parcial: la carga conserva 50 piezas/)).toBeVisible();
  await page.getByRole("button", { name: "AGREGAR" }).click();
  await expect(page.getByText("LOAD-000001: 30 piezas en el embarque.")).toBeVisible();
  await page.getByRole("button", { name: "CERRAR EMBARQUE (SALIDA DE PLANTA)" }).click();
  await page.getByRole("button", { name: "CONFIRMAR SALIDA" }).click();
  await expect(page.getByText(/Salida FOB definitiva/)).toBeVisible();
  await expect(page.getByText("EMBARCADO", { exact: true })).toBeVisible();
  const [load] = await sql<{ quantity: number; shipment_state: string }>(
    "SELECT quantity, shipment_state::text FROM load WHERE code = 'LOAD-000001'",
  );
  expect(load).toEqual({ quantity: 50, shipment_state: "PARTIALLY_SHIPPED" });
});

test("Warehouse registers a partial customer return as a new RETURN load", async ({ page }) => {
  await login(page, "almacen1"); // BR-55
  await page.goto("/devoluciones");
  await page.fill("#scan", "LOAD-000001");
  await page.keyboard.press("Enter");
  await page.getByRole("radio").first().check();
  await page.getByLabel("Piezas devueltas").fill("5");
  await page.getByLabel("Motivo").selectOption("PHYSICAL_EXCHANGE");
  await page.getByRole("button", { name: "REGISTRAR DEVOLUCIÓN" }).click();
  await expect(page.getByText(/Devolución registrada como RETURN-LOAD-000001-R\d/)).toBeVisible();
});

test("admin corrects a PN; the frozen route is untouched and genealogy is visible", async ({
  page,
}) => {
  await login(page, "admin");
  await page.goto("/admin/cargas/LOAD-000012");
  const routeBefore = await page
    .getByRole("heading", { name: "Ruta congelada y sellos" })
    .locator("..")
    .locator("..")
    .innerText();
  await page.getByRole("button", { name: "Más acciones" }).click();
  await page.getByRole("menuitem", { name: "Corregir número de parte" }).click();
  await page.getByLabel("Número de parte correcto").selectOption("AL-9902-E");
  await page.getByLabel("Motivo de la corrección").fill("Etiqueta equivocada");
  await expect(page.getByText(/La ruta congelada NO cambia/)).toBeVisible();
  await page.getByRole("button", { name: "Confirmar: Corregir número de parte" }).click();
  await expect(page.getByText(/— registrado\./)).toBeVisible();
  await expect(page.getByText("Número de parte corregido", { exact: true })).toBeVisible();
  const routeAfter = await page
    .getByRole("heading", { name: "Ruta congelada y sellos" })
    .locator("..")
    .locator("..")
    .innerText();
  expect(routeAfter).toBe(routeBefore);

  await page.goto("/admin/cargas/LOAD-000014");
  await expect(page.getByRole("heading", { name: "LOAD-000014-m1" })).toBeVisible();
  await expect(page.getByText(/recibió 120 pzs de/)).toBeVisible();
});
