import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("statistics: executive summary, tabs and combined filters applied on demand", async ({
  page,
}) => {
  await login(page, "admin");
  await page.getByRole("link", { name: "Estadísticas" }).click();
  await expect(page).toHaveURL(/\/admin\/estadisticas$/);
  await expect(page.getByRole("heading", { name: "Resumen ejecutivo" })).toBeVisible();
  // Default period: this month.
  await expect(page.getByRole("radio", { name: "Este mes" })).toBeChecked();
  for (const t of ["Producción", "Inventario actual", "Pérdidas", "HOLD activos"]) {
    await expect(
      page.getByText(t, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible();
  }

  // Tabs keep the filters; every tab renders. (Scoped: the admin menu also has "Inventario".)
  const tabs = page.getByRole("navigation", { name: "Secciones de estadísticas" });
  for (const tab of [
    "Inventario",
    "Pérdidas",
    "Procesos",
    "Calidad",
    "Embarques",
    "Inventario físico",
    "Usuarios",
  ]) {
    await tabs.getByRole("link", { name: tab, exact: true }).click();
    await expect(tabs.getByRole("link", { name: tab, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }

  // Filters only run on "Aplicar filtros".
  await tabs.getByRole("link", { name: "Pérdidas", exact: true }).click();
  await page.getByRole("radio", { name: "7 días" }).check({ force: true });
  await page.getByRole("combobox", { name: "Número de parte" }).fill("AL-3308-C"); // not the global search
  await page.getByRole("combobox", { name: /^Proceso/ }).selectOption("100");
  await page.getByRole("combobox", { name: /^Turno/ }).selectOption("Turno 2");
  await expect(page).not.toHaveURL(/pn=/);
  await page.getByRole("button", { name: "Aplicar filtros" }).click();
  await expect(page).toHaveURL(/pn=AL-3308-C/);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    r: "7d",
    pn: "AL-3308-C",
    proc: "100",
    turno: "Turno 2",
    tab: "perdidas",
  });
  await expect(page.getByText("Piezas perdidas (conteo)")).toBeVisible();

  // A filter that does not apply to the section is kept and announced.
  await tabs.getByRole("link", { name: "Embarques", exact: true }).click();
  await expect(page.getByText(/No aplica a esta sección: Proceso 100/)).toBeVisible();

  // Unknown part number: said out loud, never guessed.
  await page.goto("/admin/estadisticas?pn=NOPE");
  await expect(page.getByText(/Número de parte NOPE no existe/)).toBeVisible();

  await page.getByRole("link", { name: "Limpiar filtros" }).click();
  await expect(page).toHaveURL(/\/admin\/estadisticas\?tab=produccion$/);
});
