import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("admin lands on the dashboard with the key sections", async ({ page }) => {
  await login(page, "admin");
  await expect(page).toHaveURL(/\/admin$/);
  for (const t of ["En producción", "Pre-almacén", "Almacén", "Pérdidas hoy"]) {
    await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
  }
  for (const t of [
    "Retenidas (HOLD)",
    "Bloqueadas (aumento pendiente)",
    "En retrabajo",
    "Próximas a almacén",
    "Actividad reciente",
  ]) {
    await expect(page.getByRole("heading", { name: t })).toBeVisible();
  }
});

test("global search: scanned load id opens the detail; SO/PN list results", async ({ page }) => {
  await login(page, "admin");
  await page.getByLabel(/^Buscar/).fill("LOAD-000006"); // scanner without Enter
  await page.waitForURL(/\/admin\/cargas\/LOAD-000006$/);
  await page.getByLabel(/^Buscar/).fill("AL-5520");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/admin\/buscar\?q=AL-5520/);
  await expect(page.getByRole("link", { name: "LOAD-000003" })).toBeVisible();
});

test("load detail shows route, seals, holds and the immutable timeline", async ({ page }) => {
  await login(page, "admin");
  await page.goto("/admin/cargas/LOAD-000004");
  await expect(page.getByRole("heading", { name: "Ruta congelada y sellos" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Historial (inmutable)" })).toBeVisible();
  await expect(page.getByText("HOLD colocado", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("900 Inspección final → Pre-almacén")).toBeVisible();
  await expect(page.getByRole("button", { name: /LIBERAR HOLD/ })).toBeVisible();
  // the timeline offers no edit/delete controls
  await expect(page.getByRole("button", { name: /editar|eliminar|borrar/i })).toHaveCount(0);
});

test("inventory filters by part number", async ({ page }) => {
  await login(page, "admin");
  await page.goto("/admin/inventario?pn=AL-7710-D");
  await expect(page.getByText("400 pzs · 1 cargas")).toBeVisible();
});

test("non-admin roles cannot open admin", async ({ page }) => {
  await login(page, "cc1");
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/piso\?denied=1/);
});
