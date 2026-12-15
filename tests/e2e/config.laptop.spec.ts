import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// OLY-021: configuration moved to OLYMPUS. Atlas keeps only a notice at the old address.
test("configuration: no Admin tab; the old address shows the OLYMPUS notice", async ({ page }) => {
  await login(page, "admin");
  const nav = page.getByRole("navigation", { name: "Administración" });
  await expect(nav.getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Configuración" })).toHaveCount(0);

  await page.goto("/admin/configuracion?tab=usuarios");
  await expect(
    page.getByRole("heading", { name: "La configuración de ATLAS ahora se administra en OLYMPUS" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Crear|Guardar|Programar)/ })).toHaveCount(0);
});
