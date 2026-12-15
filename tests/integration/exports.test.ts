import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  getReconciliation,
  upsertLocation,
} from "@/application/inventory";
import { executeLoadCommand } from "@/application/load-commands";
import { getActivityBetween, getInventory, getLoadDetail } from "@/application/queries/admin";
import { resolveStatsScope } from "@/application/queries/stats/scope";
import {
  EXPORT_SECTIONS,
  SECTION_LABELS,
  loadStatsExport,
  parseSections,
  statsBook,
} from "@/app/admin/estadisticas/export";
import { DEFAULT_SHIFT_SCHEDULE as S, plantDateOf } from "@/domain/shifts";
import { parseStatsFilters } from "@/domain/stats/filters";
import { EVENT_LABELS } from "@/domain/events";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import {
  buildBook,
  buildXlsx,
  type BookSpec,
  type ExportSheet,
} from "@/infrastructure/export/xlsx";
import {
  activityExport,
  inventoryExport,
  loadHistoryExport,
  reconciliationExport,
} from "@/ui/exports";
import { LINE_STATUS_LABELS } from "@/ui/reconciliation-labels";
import { id, resetDb, seedBasics, testDb, type Fixture, enterWarehouse } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

const create = async (quantity: number) =>
  (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-1",
      quantity,
    })
  ).code;
async function exec(who: Actor, code: string, command: LoadCommand) {
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    command,
  });
}

/** Writes a multi-sheet book and reads every sheet back as plain rows. */
async function readBook(book: BookSpec) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildBook(book)) as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: (string | number | null)[][] = [];
    ws.eachRow({ includeEmpty: true }, (r) =>
      rows.push((r.values as ExcelJS.CellValue[]).slice(1).map((v) => (v ?? null) as never)),
    );
    return { name: ws.name, rows, text: rows.map((r) => r.join("|")).join("\n") };
  });
}

/** Writes the file and reads it back: meta (label → value), header and data rows. */
async function roundTrip<T>(sheet: ExportSheet<T>) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildXlsx(sheet)) as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  const rows: (string | number | null)[][] = [];
  ws.eachRow({ includeEmpty: true }, (r) =>
    rows.push((r.values as ExcelJS.CellValue[]).slice(1).map((v) => (v ?? null) as never)),
  );
  const h = rows.findIndex((r) => r[0] === sheet.columns[0].header);
  return {
    title: rows[0][0],
    meta: Object.fromEntries(
      rows
        .slice(1, h)
        .filter((r) => r.length)
        .map((r) => [r[0], r[1]]),
    ),
    header: rows[h],
    data: rows.slice(h + 1),
  };
}

describe("Excel exports mirror the screens", () => {
  it("load history: every immutable event, oldest first, with the screen's wording", async () => {
    const code = await create(150);
    await exec(fx.users.cc, code, { type: "CHANGE_QUANTITY", newQuantity: 142, reason: "rebaba" });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const d = (await getLoadDetail(db, code))!;
    const x = await roundTrip(loadHistoryExport(d, "Admin"));
    expect(x.title).toBe(`Historial de ${d.displayCode}`);
    expect(x.meta).toMatchObject({ "Número de parte": "PN-1001", "Shop Order": "SO-1" });
    expect(String(x.meta.Datos)).toMatch(process.env.DATA_MODE === "REAL" ? /Reales/ : /SIMULADOS/);
    expect(x.header).toEqual(["Fecha", "Evento", "Detalle", "Usuario", "Rol", "Versión"]);
    expect(x.data).toHaveLength(d.timeline.length);
    expect(x.data.map((r) => r[1])).toEqual(d.timeline.map((e) => EVENT_LABELS[e.type]));
    expect(x.data[0][1]).toBe(EVENT_LABELS.LOAD_CREATED);
    expect(x.data.map((r) => r[5])).toEqual(d.timeline.map((e) => e.version));
    expect(String(x.data[1][2])).toContain("142");
  });

  it("physical inventory: one row per reconciliation line; uncounted stays empty, never 0", async () => {
    const counted = await create(100);
    const missing = await create(30);
    const toWarehouse = async (code: string) => {
      for (let i = 0; i < 3; i++) {
        await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
        await exec(fx.users.fork, code, { type: "MOVE" });
      }
      await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
      await exec(fx.users.qa, code, { type: "SEAL_QUALITY" });
      await exec(fx.users.fork, code, { type: "MOVE" });
      await enterWarehouse(db, fx.users.wh, code);
    };
    await toWarehouse(counted);
    await toWarehouse(missing);
    const loc = await upsertLocation(deps, fx.users.admin, {
      code: "AD20",
      name: "ALMACÉN FG",
      inventoryStates: ["WAREHOUSE"],
    });
    const { campaignId } = await createCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      name: "Octubre",
    });
    const { campaignLocationId } = await addCampaignLocation(deps, fx.users.admin, {
      campaignId,
      locationId: loc.id,
    });
    for (const [u, f] of [
      [fx.users.wh, "COUNTER"],
      [fx.users.qa, "AUDITOR"],
      [fx.users.rcv, "VALIDATOR"],
    ] as const) {
      await assignUser(deps, fx.users.admin, { campaignLocationId, userId: u.userId, function: f });
    }
    await advanceCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      campaignId,
      to: "COUNTING",
    });
    await captureCount(deps, fx.users.wh, {
      clientActionId: id(),
      campaignLocationId,
      code: counted,
      countedQty: 98,
    });
    await advanceCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      campaignId,
      to: "RECONCILING",
    });

    const view = await getReconciliation(db, fx.users.admin, campaignId, null);
    const x = await roundTrip(reconciliationExport(view, "Admin"));
    expect(x.title).toBe("Inventario físico · Octubre");
    expect(x.data).toHaveLength(view.lines.length);
    const row = (code: string) => {
      const r = x.data.find((d) => d[0] === code)!;
      return Object.fromEntries(x.header.map((h, i) => [h, r[i] ?? null]));
    };
    const line = (code: string) => view.lines.find((l) => l.code === code)!;
    expect(row(counted)).toMatchObject({
      PN: "PN-1001",
      "Sistema (corte)": 100,
      Físico: line(counted).countedQty,
      Diferencia: line(counted).diff,
      Estado: LINE_STATUS_LABELS[line(counted).status],
    });
    expect(String(row(counted).Capturas)).toContain("AD20 98");
    expect(row(missing)).toMatchObject({ "Sistema (corte)": 30, Capturas: null });
    expect(row(missing).Estado).toBe(LINE_STATUS_LABELS[line(missing).status]);
    if (line(missing).countedQty === null) expect(row(missing).Físico).toBeNull();
  });

  it("inventory: every filtered load plus totals by PN and location", async () => {
    const a = await create(100);
    await create(40);
    await exec(fx.users.qa, a, { type: "PLACE_HOLD", reason: "revisión" });
    const inv = await getInventory(db, {}, 100_000);
    const [loads, totals] = await readBook(inventoryExport(inv, [], "Admin"));
    expect(loads.name).toBe("Cargas");
    const h = loads.rows.findIndex((r) => r[0] === "Carga");
    expect(loads.rows[h]).toEqual([
      "Carga",
      "Estado",
      "PN",
      "SO",
      "Ubicación",
      "Piezas",
      "Actualizada",
    ]);
    const data = loads.rows.slice(h + 1);
    expect(data).toHaveLength(2);
    expect(data.find((r) => r[0] === a)).toEqual(
      expect.arrayContaining(["HOLD", "PN-1001", "SO-1", 100]),
    );
    expect(totals.text).toContain("Por número de parte");
    expect(totals.text).toContain("PN-1001|2|140");
    expect(loads.text).toContain("Ninguno (cargas vivas)");
  });

  it("activity: the events of the range, oldest first", async () => {
    const code = await create(100);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const from = new Date(Date.now() - 3_600_000);
    const { items, truncated } = await getActivityBetween(db, from, new Date(Date.now() + 1000), 1);
    expect(truncated).toBe(true); // more events than the limit: the file says so
    const all = await getActivityBetween(db, from, new Date(Date.now() + 1000), 100);
    const x = await roundTrip(
      activityExport(all.items, { from: "2026-10-08", to: "2026-10-08" }, false, "Admin"),
    );
    expect(x.header).toEqual(["Fecha", "Carga", "Evento", "Detalle", "Usuario"]);
    expect(x.data.map((r) => r[2])).toEqual(all.items.map((a) => EVENT_LABELS[a.type]));
    expect(x.data[0][2]).toBe(EVENT_LABELS.LOAD_CREATED);
    expect(x.data.map((r) => r[2])).toContain(EVENT_LABELS.CYCLE_SEALED);
    expect(x.data.every((r) => r[1] === code)).toBe(true);
    expect(items).toHaveLength(1);
  });

  it("statistics: one sheet per selected section with the applied filters, plus the notes", async () => {
    const code = await create(100);
    await exec(fx.users.cc, code, { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "rebaba" });
    const now = new Date();
    const filters = parseStatsFilters(
      { r: "hoy", pn: "PN-1001" },
      plantDateOf(now, "America/Mexico_City"),
    );
    const scope = await resolveStatsScope(db, filters, S, now);
    expect(parseSections(["perdidas", "nope", "resumen"])).toEqual(["resumen", "perdidas"]);

    const all = [...EXPORT_SECTIONS];
    const data = await loadStatsExport(db, all, scope, S);
    const sheets = await readBook(statsBook(filters, scope.unknown, all, data, "Admin", now));
    expect(sheets.map((x) => x.name)).toEqual([...all.map((s) => SECTION_LABELS[s]), "Notas"]);
    for (const sh of sheets) expect(sh.text).toMatch(/SIMULADOS|Reales/);
    const losses = sheets.find((x) => x.name === "Pérdidas")!;
    expect(losses.text).toContain("Número de parte|PN-1001");
    expect(losses.text).toContain("Piezas perdidas (conteo)|10");
    expect(losses.text).toContain("PN-1001|10|0|"); // by PN: 10 counted, 0 scrap
    // a filter that does not apply to a section is announced on that sheet
    const physical = sheets.find((x) => x.name === "Inventario físico")!;
    expect(physical.text).not.toContain("No aplica a esta sección");
    expect(sheets.find((x) => x.name === "Notas")!.text).toContain("DATA GAP");

    // only what was asked
    const two = await readBook(
      statsBook(
        filters,
        [],
        ["resumen", "perdidas"],
        await loadStatsExport(db, ["resumen", "perdidas"], scope, S),
        "Admin",
        now,
      ),
    );
    expect(two.map((x) => x.name)).toEqual(["Resumen ejecutivo", "Pérdidas", "Notas"]);
  });
});
