import { expect, test } from "@playwright/test";
import { act, expectRegistered, login, operator, scan, sql } from "./helpers";

// Seed: LOAD-000011 AL-5520-B at 100 · LOAD-000012 AL-3308-C at 100 · LOAD-000010 waiting move
// LOAD-000005 at its last step awaiting the CC count · LOAD-000003 pre-warehouse awaiting entry ·
// LOAD-000004 pre-warehouse on HOLD · LOAD-000008 blocked

test("unauthenticated users are sent to login", async ({ page }) => {
  await page.goto("/piso/carga/LOAD-000001");
  await expect(page).toHaveURL(/\/login/);
});

test("wrong password shows a clear message", async ({ page }) => {
  await page.goto("/login");
  await page.fill('input[name="username"]', "cc1");
  await page.fill('input[name="password"]', "nope");
  await page.click("button:has-text('Entrar')");
  await expect(page.getByText("Usuario o contraseña incorrectos.")).toBeVisible();
});

test("scanner without Enter auto-submits a complete code", async ({ page }) => {
  await login(page, "cc1");
  await page.fill("#scan", "LOAD-000011");
  await page.waitForURL(/\/piso\/carga\/LOAD-000011$/);
  await expect(page.getByRole("heading", { name: "LOAD-000011" })).toBeVisible();
});

test("BR-55: CC counts, then confirms the load at the next step before counting it", async ({
  page,
  browser,
}) => {
  await login(page, "cc1");
  await scan(page, "LOAD-000011");
  await act(page, "CONFIRMAR 300 PIEZAS");
  await expectRegistered(page);
  await expect(page.getByText(/Siguiente proceso: 200 trim \(troquel\)/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^CONFIRMAR 300/ })).toHaveCount(0);
  await page.getByRole("button", { name: "SÍ, LA CARGA ESTÁ AQUÍ" }).click();
  await expect(
    page.getByText(
      /Estás escaneando LOAD-000011 en 200 trim \(troquel\)\. ¿Confirmas que la carga se encuentra aquí\?/,
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "CONFIRMAR", exact: true }).click();
  await expectRegistered(page);
  await expect(
    page.getByText("Falta validación de Cycle Counter en 200 trim (troquel)."),
  ).toBeVisible();

  // The forklift no longer records moves in production (it loads trucks at the dock).
  const fork = await operator(browser, "monta1", { ...test.info().project.use });
  await scan(fork, "LOAD-000011");
  await expect(fork.getByRole("button", { name: /CONFIRMAR|ESTÁ AQUÍ|MOVER/ })).toHaveCount(0);
});

test("stale screen: second operator's late confirmation is rejected, not applied", async ({
  browser,
}) => {
  const use = test.info().project.use;
  const a = await operator(browser, "cc1", use);
  const b = await operator(browser, "cc2", use);
  await scan(a, "LOAD-000012");
  await scan(b, "LOAD-000012");
  await act(a, "CONFIRMAR 140 PIEZAS");
  await expectRegistered(a);
  await act(b, "CONFIRMAR 140 PIEZAS");
  await expect(b.getByText(/cambió mientras la veías/)).toBeVisible();
  await b.getByRole("button", { name: "ACTUALIZAR INFORMACIÓN" }).click();
  await expect(b.getByText(/Siguiente proceso: 200 trim \(troquel\)/)).toBeVisible();
  const seals = await sql(
    "SELECT count(*)::int AS n FROM seal s JOIN load l ON l.id = s.load_id WHERE l.code = $1",
    ["LOAD-000012"],
  );
  expect(seals[0].n).toBe(1);
});

test("lost response + retry does not duplicate (idempotency end to end)", async ({ page }) => {
  await login(page, "cc1");
  await scan(page, "LOAD-000005"); // seed: at its last step, awaiting the count
  // Let the first server-action POST reach the server, then drop its response.
  let dropped = false;
  await page.route("**/piso/carga/**", async (route) => {
    if (!dropped && route.request().method() === "POST") {
      dropped = true;
      await route.fetch();
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  await act(page, "CONFIRMAR 150 PIEZAS");
  await expect(page.getByText("No sabemos si se registró")).toBeVisible();
  await page.getByRole("button", { name: "REINTENTAR" }).click();
  await expectRegistered(page);
  const seals = await sql(
    "SELECT count(*)::int AS n FROM seal s JOIN load l ON l.id = s.load_id JOIN load_route_step st ON st.id = s.route_step_id WHERE l.code = $1 AND st.position = (SELECT max(position) FROM load_route_step x WHERE x.load_id = l.id)",
    ["LOAD-000005"],
  );
  expect(seals[0].n).toBe(1);
});

test("HOLD by Cycle Counter blocks; Cycle Counter/Admin release it (BR-55)", async ({
  page,
  browser,
}) => {
  await login(page, "cc1");
  await scan(page, "LOAD-000010");
  await act(page, "PONER EN HOLD", {
    "Motivo del HOLD": "Fuera de dimensión", // catalog (BR-39)
    Comentario: "Rebaba excesiva",
  });
  await expectRegistered(page);
  await expect(page.getByText("HOLD: Fuera de dimensión")).toBeVisible();
  const qa = await operator(browser, "admin", test.info().project.use);
  await scan(qa, "LOAD-000010");
  await act(qa, "LIBERAR HOLD: Fuera de dimensión", { Comentario: "Revisado con muestra" });
  await expectRegistered(qa);
  await expect(qa.getByText(/^HOLD:/)).toHaveCount(0);
});

test("CC takes a load to zero: it becomes VACÍA and stays in the system", async ({ page }) => {
  await login(page, "cc2");
  await scan(page, "LOAD-000007"); // seed: at a step, awaiting CC
  await page.getByRole("button", { name: "CAMBIAR CANTIDAD" }).click();
  await page.getByLabel("Cantidad física contada").fill("0");
  await expect(page.getByText("Indica el motivo.")).toHaveCount(0);
  await page.getByRole("button", { name: "CONFIRMAR", exact: true }).click();
  await expect(page.getByText("Indica el motivo.")).toBeVisible();
  await page.getByLabel(/^Motivo/).selectOption({ label: "Faltante en conteo" }); // loss catalog
  await expect(page.getByText(/quedará VACÍA/)).toBeVisible();
  await page.getByRole("button", { name: "CONFIRMAR", exact: true }).click();
  await expectRegistered(page);
  await expect(page.getByText("VACÍA (0)")).toBeVisible();
  await expect(page.getByRole("button", { name: /CONFIRMAR/ })).toHaveCount(0);
});

test("pre-warehouse goes straight to the warehouse (no digital RCV); a HOLD blocks it", async ({
  page,
}) => {
  await login(page, "almacen1");
  await scan(page, "LOAD-000004"); // HOLD by Quality in pre-warehouse
  await expect(page.getByRole("button", { name: /ALMACÉN/ })).toHaveCount(0);
  await scan(page, "LOAD-000003");
  await expect(
    page.getByText("Ruta terminada: falta confirmar su entrada a almacén."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /RCV/ })).toHaveCount(0);
  await act(page, "DAR ENTRADA A ALMACÉN");
  await expectRegistered(page);
  const rcv = await sql<{ n: string }>("SELECT count(*)::text AS n FROM rcv_review");
  expect(rcv[0].n).toBe("0");
});

test("Admin approves a pending quantity increase", async ({ page }) => {
  await login(page, "admin");
  await scan(page, "LOAD-000008");
  await expect(page.getByText(/BLOQUEADA: aumento pendiente 90 → 96/)).toBeVisible();
  await act(page, "APROBAR AUMENTO 90 → 96", { "Nota de resolución": "Conteo verificado" });
  await expectRegistered(page);
  await expect(page.getByText("96", { exact: true })).toBeVisible();
});

test("roles without permission cannot open ticket creation", async ({ page }) => {
  await login(page, "monta1");
  await page.goto("/tickets/nuevo");
  await expect(page).toHaveURL(/\/piso\?denied=1/);
  await expect(page.getByText("Tu rol no tiene acceso a esa pantalla.")).toBeVisible();
});

test("BR-55: 'no está aquí' blocks the count and alerts administration", async ({ page }) => {
  await login(page, "cc1");
  await scan(page, "LOAD-000010"); // seed: step done, the CC confirms the next one (after the HOLD test released it)
  await act(page, "NO ESTÁ AQUÍ", {
    "¿Dónde se encuentra la carga?": "Otro lugar (escribirlo)",
    Lugar: "Patio",
  });
  await expectRegistered(page);
  await expect(page.getByText(/Reportada fuera de lugar/)).toBeVisible();
  const rows = await sql<{ n: number }>(
    "SELECT count(*)::int AS n FROM misplacement_report r JOIN load l ON l.id = r.load_id WHERE l.code = 'LOAD-000010' AND r.resolved_at IS NULL",
  );
  expect(rows[0].n).toBe(1);
});
