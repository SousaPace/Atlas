import { expect, type Browser, type Page } from "@playwright/test";
import { Client } from "pg";

export const PASSWORD = "planta123";

export async function login(page: Page, username: string) {
  await page.goto("/login");
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="password"]', PASSWORD);
  await page.click("button:has-text('Entrar')");
  await page.waitForURL(/\/(piso|admin)/);
}

/** Separate browser context per operator (different devices on the floor). */
export async function operator(browser: Browser, username: string, options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await login(page, username);
  return page;
}

export async function scan(page: Page, code: string) {
  await page.goto("/piso");
  await page.fill("#scan", code);
  await page.keyboard.press("Enter");
  await page.waitForURL(new RegExp(`/piso/carga/${code}$`));
}

export async function act(page: Page, button: string | RegExp, fill: Record<string, string> = {}) {
  await page.getByRole("button", { name: button }).first().click();
  for (const [label, value] of Object.entries(fill)) {
    const field = page.getByLabel(label);
    // Catalog reasons (BR-39) are a list; everything else is typed.
    if ((await field.evaluate((el) => el.tagName)) === "SELECT")
      await field.selectOption({ label: value });
    else await field.fill(value);
  }
  await page.getByRole("button", { name: "CONFIRMAR", exact: true }).click();
}

export async function expectRegistered(page: Page) {
  await expect(page.getByText(/— registrado\./)).toBeVisible();
}

export async function sql<T extends Record<string, unknown>>(
  query: string,
  params: unknown[] = [],
) {
  const db = new Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  try {
    return (await db.query<T>(query, params)).rows;
  } finally {
    await db.end();
  }
}
