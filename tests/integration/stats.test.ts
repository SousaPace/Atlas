import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import type { Deps } from "@/application/deps";
import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  resolveLine,
  upsertLocation,
  validateLocation,
} from "@/application/inventory";
import { executeLoadCommand } from "@/application/load-commands";
import { reworkUseCase } from "@/application/load-operations";
import { currentInventory, inventoryEvolution } from "@/application/queries/stats/inventory";
import { getLossStats } from "@/application/queries/stats/losses";
import { getPhysicalStats } from "@/application/queries/stats/physical";
import { getProcessStats } from "@/application/queries/stats/processes";
import { getProductionStats } from "@/application/queries/stats/production";
import { getQualityStats } from "@/application/queries/stats/quality";
import { resolveStatsScope } from "@/application/queries/stats/scope";
import { getShipmentStats } from "@/application/queries/stats/shipments";
import { getStatsSummary } from "@/application/queries/stats/summary";
import { getUserStats } from "@/application/queries/stats/users";
import { registerReturnUseCase } from "@/application/returns";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "@/application/shipments";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { DEFAULT_SHIFT_SCHEDULE as S, zonedTimeToUtc } from "@/domain/shifts";
import { parseStatsFilters } from "@/domain/stats/filters";
import {
  id,
  resetDb,
  seedBasics,
  testDb,
  type Fixture,
  enterWarehouse,
  readyToShip,
} from "./helpers";

const db = testDb();
let fx: Fixture;
// Plant clock under test control. 2026-09-28 is a Monday (Turno 1 07:30–15:30).
let now = new Date();
const deps: Deps = { db, clock: () => now };
const at = (d: number, hh: number, mm = 0) => {
  now = zonedTimeToUtc(2026, 9, d, hh, mm, S.timeZone);
};
/** Every operation takes one minute of plant time. */
const tick = () => {
  now = new Date(now.getTime() + 60_000);
};

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

async function create(partNumber: string, quantity: number, so = "SO-1") {
  return (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber,
      shopOrderNumber: so,
      quantity,
    })
  ).code;
}
async function exec(who: Actor, code: string, command: LoadCommand) {
  tick();
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    command,
  });
}
/** PN-2002 route is 100 → 200: count, confirm at 200, count (BR-55), warehouse (no digital RCV). */
async function toWarehouse(code: string) {
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await enterWarehouse(deps, fx.users.wh, code);
}
async function rework(who: Actor, code: string, quantity: number, returnToPosition: number) {
  tick();
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return reworkUseCase(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    quantity,
    reason: "Rebaba",
    returnToPosition,
  });
}
async function scope(raw: Record<string, string>, today = "2026-09-30") {
  return resolveStatsScope(db, parseStatsFilters(raw, today), S, now);
}

describe("production statistics", () => {
  it("counts pieces at their first warehouse entry, by day, PN, shift and target", async () => {
    await db.productionTarget.create({
      data: { period: "DAY", quantity: 100, effectiveFrom: new Date("2026-09-01") },
    });
    at(28, 8);
    const a = await create("PN-2002", 100);
    await exec(fx.users.cc, a, { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "golpe" });
    await toWarehouse(a); // enters Monday ~08:00 (Turno 1) with 90 pieces
    at(29, 16);
    const b = await create("PN-2002", 40);
    await toWarehouse(b); // Tuesday 16:00 (Turno 2)
    await create("PN-1001", 70); // never reaches the warehouse

    const s = await scope({ r: "rango", desde: "2026-09-28", hasta: "2026-09-29" });
    const p = await getProductionStats(db, s, S);
    expect(p.totals).toEqual({ pieces: 130, loads: 2, value: 130 * 4, unpricedPieces: 0 });
    expect(p.series.map((x) => [x.key, x.pieces, x.target])).toEqual([
      ["2026-09-28", 90, 100],
      ["2026-09-29", 40, 100],
    ]);
    expect(p.target).toEqual({
      kind: "OK",
      produced: 130,
      target: 200,
      pct: 65,
      composite: false,
    });
    expect(p.byPn).toEqual([{ pn: "PN-2002", description: "Tapa", pieces: 130, loads: 2 }]);
    // Each process completed twice (once per load), with the quantity at completion.
    expect(p.byProcess.map((x) => [x.code, x.pieces, x.steps])).toEqual([
      ["100", 130, 2],
      ["200", 130, 2],
    ]);

    const t2 = await getProductionStats(
      db,
      await scope({ r: "rango", desde: "2026-09-28", hasta: "2026-09-29", turno: "Turno 2" }),
      S,
    );
    expect(t2.totals.pieces).toBe(40);
    expect(t2.target.kind).toBe("NONE"); // targets have no shift
    // BR-40: a shift target answers the shift question; a process target the process one.
    const proc100 = await db.process.findUniqueOrThrow({ where: { code: "100" } });
    await db.productionTarget.createMany({
      data: [
        {
          period: "DAY",
          shiftName: "Turno 2",
          quantity: 50,
          effectiveFrom: new Date("2026-09-01"),
        },
        {
          period: "DAY",
          processId: proc100.id,
          quantity: 65,
          effectiveFrom: new Date("2026-09-01"),
        },
      ],
    });
    const t2b = await getProductionStats(
      db,
      await scope({ r: "rango", desde: "2026-09-28", hasta: "2026-09-29", turno: "Turno 2" }),
      S,
    );
    expect(t2b.target).toMatchObject({ kind: "OK", produced: 40, target: 100, pct: 40 });
    const all = await getProductionStats(db, s, S);
    expect(all.byProcess.find((x) => x.code === "100")).toMatchObject({ target: 130, pct: 100 });

    const other = await getProductionStats(db, await scope({ r: "mes", pn: "PN-1001" }), S);
    expect(other.totals.pieces).toBe(0);
    const unknown = await getProductionStats(db, await scope({ r: "mes", pn: "NOPE" }), S);
    expect(unknown.totals.pieces).toBe(0);
  });

  it("re-entries after rework and warehouse rework children are not new production", async () => {
    at(28, 8);
    const a = await create("PN-2002", 50);
    await toWarehouse(a);
    await rework(fx.users.admin, a, 50, 2); // whole load back to 200, then warehouse again
    await exec(fx.users.cc, a, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" });
    await enterWarehouse(deps, fx.users.wh, a);
    const b = await create("PN-2002", 30);
    await toWarehouse(b);
    const r = await rework(fx.users.admin, b, 10, 2); // child b-R1 with 10 pieces
    const child = r.childCode!;
    await exec(fx.users.cc, child, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, child, { type: "CONFIRM_CYCLE" });
    await enterWarehouse(deps, fx.users.wh, child);
    const p = await getProductionStats(db, await scope({ r: "mes" }), S);
    expect(p.totals).toMatchObject({ pieces: 50 + 30, loads: 2 });
    // Rework steps are reported apart in the per-process view.
    expect(p.byProcess.find((x) => x.code === "200")).toMatchObject({ reworkPieces: 60 });
  });
});

describe("operation statistics over one plant day", () => {
  /**
   * Monday 2026-09-28, PN-2002 (100 → 200, $4) unless noted:
   *  A 100 → loss 5 at 100 → warehouse (95) → 45 shipped → 5 returned (return load, HOLD)
   *  B 60  → at 200, HOLD, resolved to scrap 10 (50 left, still at 200, not validated)
   *  C 40  → warehouse entry pending, HOLD by Admin (open)
   *  D PN-1001 30 → just created at 100
   */
  let codes: Record<"A" | "B" | "C" | "D", string>;
  beforeEach(async () => {
    at(28, 8);
    const A = await create("PN-2002", 100);
    await exec(fx.users.cc, A, { type: "CHANGE_QUANTITY", newQuantity: 95, reason: "Golpe" });
    await toWarehouse(A);
    const B = await create("PN-2002", 60);
    await exec(fx.users.cc, B, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, B, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.admin, B, { type: "PLACE_HOLD", reason: "Porosidad" });
    const hold = await db.hold.findFirstOrThrow({ where: { load: { code: B } } });
    await exec(fx.users.admin, B, {
      type: "RESOLVE_HOLD_TO_SCRAP",
      holdId: hold.id,
      quantity: 10,
      reason: "Poro",
    });
    const C = await create("PN-2002", 40);
    await exec(fx.users.cc, C, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, C, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, C, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.admin, C, { type: "PLACE_HOLD", reason: "Etiqueta dañada" });
    const D = await create("PN-1001", 30);

    tick();
    const sh = await createShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      customer: "X",
    });
    const item = await addShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: sh.shipmentId,
      loadCode: A,
      quantity: 45,
    });
    await readyToShip(deps, sh.shipmentId);
    await confirmShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: sh.shipmentId,
      expectedItems: [{ itemId: item.itemId, quantity: 45 }],
    });
    tick();
    await registerReturnUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      shipmentItemId: item.itemId,
      quantity: 5,
      reason: "RMA",
    });
    codes = { A, B, C, D };
    at(28, 12); // queries run at noon
  });

  it("inventory rebuilt from the event log matches the live projection", async () => {
    const s = await scope({ r: "rango", desde: "2026-09-27", hasta: "2026-09-28" });
    const cur = await currentInventory(db, s);
    expect(cur.byStage.map((x) => [x.stage, x.pieces, x.loads])).toEqual([
      ["PRODUCTION", 50 + 30, 2],
      ["PRE_WAREHOUSE", 40 + 5, 2],
      ["WAREHOUSE", 50, 1],
    ]);
    expect(cur.totals.value).toBe(50 * 4 + 30 * 12.5 + 45 * 4 + 50 * 4);
    expect(cur.byProcess).toEqual([
      { code: "100", name: "Inyección", loads: 1, pieces: 30 },
      { code: "200", name: "Granallado", loads: 1, pieces: 50 },
    ]);
    const evo = await inventoryEvolution(db, s);
    expect(evo.map((p) => [p.key, p.PRODUCTION, p.PRE_WAREHOUSE, p.WAREHOUSE])).toEqual([
      ["2026-09-27", 0, 0, 0],
      ["2026-09-28", 80, 45, 50],
    ]);
    expect(evo[1].value).toBe(cur.totals.value);
    const at200 = await inventoryEvolution(
      db,
      await scope({ r: "rango", desde: "2026-09-28", hasta: "2026-09-28", proc: "200" }),
    );
    expect(at200[0].pieces).toBe(50);
  });

  it("losses keep count differences and scrap apart", async () => {
    const l = await getLossStats(db, await scope({ r: "hoy" }, "2026-09-28"));
    expect(l.totals).toMatchObject({
      countPieces: 5,
      scrapPieces: 10,
      countValue: 20,
      scrapValue: 40,
    });
    expect(l.byProcess.map((x) => [x.key, x.countPieces, x.scrapPieces])).toEqual([
      ["200", 0, 10],
      ["100", 5, 0],
    ]);
    expect(l.countReasons).toEqual([{ label: "Golpe", count: 1, pieces: 5, catalog: false }]);
    const onlyScrapUser = await getLossStats(
      db,
      await scope({ r: "hoy", usr: "admin" }, "2026-09-28"), // BR-55: scrap is Admin's
    );
    expect(onlyScrapUser.totals).toMatchObject({ countPieces: 0, scrapPieces: 10 });
  });

  it("quality: holds and returns (no RCV indicators, BR-44)", async () => {
    const q = await getQualityStats(db, await scope({ r: "hoy" }, "2026-09-28"));
    expect(q.holds.created).toBe(3); // B porosity, C label, return hold
    expect(q.holds.active.map((h) => h.code).sort()).toEqual(
      [codes.C, expect.stringMatching(/^RETURN-/)].sort(),
    );
    expect(q.holds.released.count).toBe(1);
    expect(q.holds.byResolution).toContainEqual({ resolution: "SCRAP", count: 1 });
    expect(q).not.toHaveProperty("rcv");
    const sh = await getShipmentStats(db, await scope({ r: "hoy" }, "2026-09-28"));
    expect(sh.totals).toMatchObject({ shipments: 1, pieces: 45, value: 180, produced: 95 });
    expect(sh.returns).toMatchObject({ count: 1, pieces: 5, value: 20 });
    expect(sh.byPn.find((x) => x.pn === "PN-2002")).toMatchObject({ shipped: 45, stock: 50 });
  });

  it("processes, stopped loads, validations and pending actions", async () => {
    const s = await scope({ r: "hoy" }, "2026-09-28");
    const p = await getProcessStats(db, s);
    expect(p.byProcess.map((x) => [x.code, x.steps])).toEqual([
      ["100", 3],
      ["200", 2],
    ]);
    expect(p.leadTime.loads).toBe(1);
    // At noon B (at 200 since ~08:20, target 45) and D (at 100 since ~08:40, target 60) are late.
    expect(p.stopped.map((x) => [x.code, x.reasons])).toEqual([
      [codes.D, ["Excede tiempo meta"]],
      [codes.B, ["Excede tiempo meta"]],
    ]);
    const u = await getUserStats(db, s);
    expect(u.compliance).toMatchObject({ required: 7, done: 5, pending: 2 });
    expect(u.pending).toEqual(
      expect.arrayContaining([
        {
          kind: "CYCLE_SEAL",
          label: "Validación Cycle Counter",
          roles: ["CYCLE_COUNTER", "SUPERADMIN"],
          loads: 2,
        },
        {
          kind: "RELEASE_HOLD",
          label: "Liberar HOLD",
          roles: ["CYCLE_COUNTER", "ADMIN", "SUPERADMIN"], // BR-55
          loads: 2,
        },
      ]),
    );
    expect(u.byRole.find((r) => r.role === "CYCLE_COUNTER")).toMatchObject({ cycleSeals: 5 });
    // BR-55: moves are the Cycle Counter's location confirmations.
    expect(u.users.find((x) => x.username === "cc")).toMatchObject({ moves: 5 });

    const sum = await getStatsSummary(db, s, S);
    expect(sum).toMatchObject({
      production: { pieces: 95 },
      inventory: { pieces: 175 },
      losses: { countPieces: 5, scrapPieces: 10 },
      holds: { active: 2, created: 3 },
      shipments: { pieces: 45 },
      physical: null,
      validations: { pending: 2 },
    });
  });
});

describe("physical inventory statistics", () => {
  it("reports accuracy, shortages and per-location precision of closed campaigns", async () => {
    at(28, 8);
    const a = await create("PN-2002", 100);
    const b = await create("PN-2002", 30);
    await toWarehouse(a);
    await toWarehouse(b);
    const adm = fx.users.admin;
    const fg = await upsertLocation(deps, adm, {
      code: "AD20",
      name: "ALMACÉN FG",
      inventoryStates: ["WAREHOUSE"],
    });
    const { campaignId } = await createCampaign(deps, adm, { clientActionId: id(), name: "Sep" });
    const { campaignLocationId: FG } = await addCampaignLocation(deps, adm, {
      campaignId,
      locationId: fg.id,
    });
    for (const [u, f] of [
      [fx.users.wh, "COUNTER"],
      [fx.users.admin, "AUDITOR"],
      [fx.users.rcv, "VALIDATOR"],
    ] as const)
      await assignUser(deps, adm, { campaignLocationId: FG, userId: u.userId, function: f });
    const advance = (to: "COUNTING" | "RECONCILING" | "CLOSED") => {
      tick();
      return advanceCampaign(deps, adm, { clientActionId: id(), campaignId, to });
    };
    await advance("COUNTING");
    const count = (code: string, qty: number) =>
      captureCount(deps, fx.users.wh, {
        clientActionId: id(),
        campaignLocationId: FG,
        code,
        countedQty: qty,
      });
    await count(a, 100);
    const short = await count(b, 25);
    await advance("RECONCILING");
    const line = await db.inventorySnapshotLine.findFirstOrThrow({ where: { loadCode: b } });
    await resolveLine(deps, fx.users.admin, {
      clientActionId: id(),
      campaignLocationId: FG,
      lineKey: `load:${line.loadId}`,
      validCountId: short.captureId,
      note: "Recontado",
    });
    await validateLocation(deps, fx.users.rcv, { campaignLocationId: FG });
    await advance("CLOSED");

    const p = await getPhysicalStats(db, await scope({ r: "mes" }));
    expect(p.total).toMatchObject({
      lines: 2,
      match: 1,
      shortage: 1,
      accuracy: 50,
      missingLines: 1,
      missingPieces: 5,
      surplusPieces: 0,
      netDiffPieces: -5,
      netDiffValue: -20,
    });
    expect(p.byLocation).toEqual([expect.objectContaining({ code: "AD20", accuracy: 50 })]);
    expect(p.campaigns).toHaveLength(1);
    const otherPn = await getPhysicalStats(db, await scope({ r: "mes", pn: "PN-1001" }));
    expect(otherPn.total).toMatchObject({ lines: 0, accuracy: null });
    const unknownLoc = await scope({ r: "mes", loc: "NOPE" });
    expect(unknownLoc.unknown).toEqual(["Localización NOPE"]);
    expect((await getPhysicalStats(db, unknownLoc)).total).toMatchObject({ lines: 0 });
    // …and it does not empty metrics that have no location.
    expect((await getProductionStats(db, unknownLoc, S)).totals.pieces).toBe(130);
    const prev = await getPhysicalStats(db, await scope({ r: "mes-anterior" }));
    expect(prev.total).toBeNull();
  });
});

describe("unknown price is never $0 (D9)", () => {
  it("pieces of a PN without price are left out of every value and reported apart", async () => {
    at(28, 8);
    await db.product.create({ data: { partNumber: "PN-NOPRICE", description: null } });
    const { publishProductRoute } = await import("@/application/product-routes");
    await publishProductRoute(deps, fx.users.admin, {
      clientActionId: id(),
      partNumber: "PN-NOPRICE",
      steps: [100, 200].map((n) => ({ processCode: String(n), routingSeq: n })),
    });
    const priced = await create("PN-2002", 10); // $4
    await toWarehouse(priced);
    const unpriced = await create("PN-NOPRICE", 30);
    await exec(fx.users.cc, unpriced, {
      type: "CHANGE_QUANTITY",
      newQuantity: 25,
      reason: "golpe",
    });
    await toWarehouse(unpriced);
    const s = await scope({ r: "hoy" }, "2026-09-28");
    const prod = await getProductionStats(db, s, S);
    expect(prod.totals).toMatchObject({ pieces: 35, value: 40, unpricedPieces: 25 });
    const inv = await currentInventory(db, s);
    expect(inv.totals).toMatchObject({ pieces: 35, value: 40, unpricedPieces: 25 });
    const loss = await getLossStats(db, s);
    expect(loss.totals).toMatchObject({ countPieces: 5, countValue: 0, unpricedPieces: 5 });
  });
});
