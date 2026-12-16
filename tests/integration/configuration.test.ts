import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelPrice,
  correctPrice,
  createProduct,
  schedulePrice,
  setProductActive,
} from "@/application/configuration/products";
import { setProcessActive, updateProcess } from "@/application/configuration/processes";
import {
  cancelShiftVersion,
  createReason,
  scheduleShiftVersion,
  setPrintingConfig,
  setReasonActive,
  updateReason,
} from "@/application/configuration/settings";
import { setTarget } from "@/application/configuration/targets";
import {
  changeUserRole,
  createUser,
  resetUserPassword,
  setUserActive,
} from "@/application/configuration/users";
import { createLoadUseCase } from "@/application/create-load";
import type { Deps } from "@/application/deps";
import { executeLoadCommand } from "@/application/load-commands";
import { reworkUseCase } from "@/application/load-operations";
import { publishProductRoute } from "@/application/product-routes";
import { getLossStats } from "@/application/queries/stats/losses";
import { resolveStatsScope } from "@/application/queries/stats/scope";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { DEFAULT_SHIFT_SCHEDULE as S, sessionExpiry, zonedTimeToUtc } from "@/domain/shifts";
import { parseStatsFilters } from "@/domain/stats/filters";
import { login } from "@/infrastructure/auth/sessions";
import { getShiftHistory } from "@/infrastructure/config/shift-schedule";
import { priceAt } from "@/infrastructure/db/prices";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
let fx: Fixture;
let now = new Date();
const deps: Deps = { db, clock: () => now };
const at = (m: number, d: number, hh: number, mm = 0) => {
  now = zonedTimeToUtc(2026, m, d, hh, mm, S.timeZone);
};
const tick = () => {
  now = new Date(now.getTime() + 60_000);
};

beforeEach(async () => {
  await resetDb(db);
  at(9, 28, 8); // Monday
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

async function rejects(p: Promise<unknown>, code: string, msg?: RegExp) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  if (msg) expect((e as DomainError).message).toMatch(msg);
}
const create = async (pn: string, qty: number) =>
  (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: pn,
      shopOrderNumber: "SO-1",
      quantity: qty,
    })
  ).code;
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
const pnId = async (pn: string) =>
  (await db.product.findUniqueOrThrow({ where: { partNumber: pn } })).id;
const audits = (action: string) => db.auditLog.findMany({ where: { action } });

describe("prices with effective dates (BR-36)", () => {
  it("values each event with the price in force at that moment", async () => {
    const p = await pnId("PN-2002"); // initial price 4
    const a = await create("PN-2002", 100);
    await exec(fx.users.cc, a, { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "golpe" });
    // New price from Tuesday 00:00, scheduled on Monday.
    const tuesday = zonedTimeToUtc(2026, 9, 29, 0, 0, S.timeZone);
    await schedulePrice(deps, fx.users.admin, {
      clientActionId: id(),
      productId: p,
      unitPrice: "10",
      effectiveFrom: tuesday.toISOString(),
    });
    expect((await priceAt(db, p, now))?.toString()).toBe("4");
    at(9, 29, 9);
    await exec(fx.users.cc, a, { type: "CHANGE_QUANTITY", newQuantity: 85, reason: "golpe" });
    const s = await resolveStatsScope(
      db,
      parseStatsFilters({ r: "rango", desde: "2026-09-28", hasta: "2026-09-29" }, "2026-09-29"),
      S,
      now,
    );
    const l = await getLossStats(db, s);
    expect(l.totals).toMatchObject({ countPieces: 15, countValue: 10 * 4 + 5 * 10 });
  });

  it("never retroactive; future prices can be cancelled, applied ones only corrected", async () => {
    const p = await pnId("PN-2002");
    await rejects(
      schedulePrice(deps, fx.users.admin, {
        clientActionId: id(),
        productId: p,
        unitPrice: "5",
        effectiveFrom: new Date(now.getTime() - 60_000).toISOString(),
      }),
      "INVALID_INPUT",
      /hacia atrás/,
    );
    const future = new Date(now.getTime() + 86_400_000).toISOString();
    const { priceId } = await schedulePrice(deps, fx.users.admin, {
      clientActionId: id(),
      productId: p,
      unitPrice: "5",
      effectiveFrom: future,
    });
    await rejects(
      schedulePrice(deps, fx.users.admin, {
        clientActionId: id(),
        productId: p,
        unitPrice: "6",
        effectiveFrom: future,
      }),
      "INVALID_INPUT",
      /misma vigencia/,
    );
    await cancelPrice(deps, fx.users.admin, {
      clientActionId: id(),
      priceId,
      reason: "Error de captura",
    });
    expect((await db.productPrice.findUniqueOrThrow({ where: { id: priceId } })).status).toBe(
      "CANCELLED",
    );

    // The initial price is in force: it cannot be cancelled, only corrected (kept as history).
    const initial = await db.productPrice.findFirstOrThrow({
      where: { productId: p, status: "ACTIVE" },
    });
    await rejects(
      cancelPrice(deps, fx.users.admin, {
        clientActionId: id(),
        priceId: initial.id,
        reason: "x x x",
      }),
      "INVALID_STATE",
    );
    const fixed = await correctPrice(deps, fx.users.admin, {
      clientActionId: id(),
      priceId: initial.id,
      unitPrice: "4.5",
      reason: "Precio pactado con cliente",
    });
    const old = await db.productPrice.findUniqueOrThrow({ where: { id: initial.id } });
    expect(old).toMatchObject({ status: "SUPERSEDED", supersededById: fixed.priceId });
    expect((await priceAt(db, p, now))?.toString()).toBe("4.5");
    expect(await audits("CORRECT_PRICE")).toHaveLength(1);

    // History rows cannot be deleted or rewritten, even directly in the database.
    await expect(db.$executeRawUnsafe(`DELETE FROM product_price`)).rejects.toThrow(
      /never deleted/,
    );
    await expect(
      db.$executeRawUnsafe(`UPDATE product_price SET unit_price = 1 WHERE id = '${fixed.priceId}'`),
    ).rejects.toThrow(/only ACTIVE/);
  });
});

describe("products and processes (BR-38)", () => {
  it("an inactive product still gets new loads (OLY-013); existing loads continue; reactivation keeps it", async () => {
    const p = await pnId("PN-2002");
    const a = await create("PN-2002", 10);
    await setProductActive(deps, fx.users.admin, {
      clientActionId: id(),
      productId: p,
      active: false,
      reason: "Descontinuado por cliente",
    });
    expect(await create("PN-2002", 5)).toMatch(/^LOAD-/); // user decision 2026-12-09 (OLY-013)
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" }); // existing load keeps working
    await setProductActive(deps, fx.users.admin, {
      clientActionId: id(),
      productId: p,
      active: true,
      reason: "Reactivado",
    });
    expect(await create("PN-2002", 5)).toMatch(/^LOAD-/);
    const log = await audits("DEACTIVATE_PRODUCT");
    expect(log[0].metadata).toMatchObject({ reason: "Descontinuado por cliente" });
    await rejects(
      setProductActive(deps, fx.users.admin, {
        clientActionId: id(),
        productId: p,
        active: true,
        reason: "otra vez",
      }),
      "INVALID_STATE",
    );
  });

  it("a process in a current route cannot be deactivated; loads with it in the frozen route finish it", async () => {
    const proc = await db.process.findUniqueOrThrow({ where: { code: "200" } });
    const a = await create("PN-2002", 10); // frozen route 100 → 200
    const deact = {
      clientActionId: id(),
      processId: proc.id,
      active: false,
      reason: "Máquina retirada",
    };
    await rejects(
      setProcessActive(deps, fx.users.admin, deact),
      "INVALID_STATE",
      /PN-1001, PN-2002|PN-2002, PN-1001/,
    );
    for (const pn of ["PN-1001", "PN-2002"])
      await publishProductRoute(deps, fx.users.admin, {
        clientActionId: id(),
        partNumber: pn,
        processCodes: pn === "PN-1001" ? ["100", "300", "900"] : ["100"],
      });
    await setProcessActive(deps, fx.users.admin, { ...deact, clientActionId: id() });
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, a, { type: "CONFIRM_LOCATION" }); // into 200 (inactive now) — allowed
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" }); // last count → warehouse entry (BR-55)
    expect((await db.load.findUniqueOrThrow({ where: { code: a } })).inventoryState).toBe(
      "PRE_WAREHOUSE",
    );
    // …and it cannot be used in a new route.
    await expect(
      publishProductRoute(deps, fx.users.admin, {
        clientActionId: id(),
        partNumber: "PN-2002",
        processCodes: ["100", "200"],
      }),
    ).rejects.toThrow(/inactivos: 200/);
  });

  it("process changes only affect loads created afterwards", async () => {
    const proc = await db.process.findUniqueOrThrow({ where: { code: "100" } });
    const a = await create("PN-2002", 10);
    await updateProcess(deps, fx.users.admin, {
      clientActionId: id(),
      processId: proc.id,
      name: "Inyección alta presión",
      targetMinutes: 75,
      department: 100,
    });
    const b = await create("PN-2002", 10);
    const step = async (code: string) =>
      db.loadRouteStep.findFirstOrThrow({
        where: { load: { code }, position: { gte: 0 } },
        orderBy: { position: "asc" },
      });
    expect(await step(a)).toMatchObject({
      processNameSnapshot: "Inyección",
      targetMinutesSnapshot: 60,
    });
    expect(await step(b)).toMatchObject({
      processNameSnapshot: "Inyección alta presión",
      targetMinutesSnapshot: 75,
    });
  });
});

describe("targets (BR-40)", () => {
  it("adds rows from today or later, never on the same date twice, and can retire a series", async () => {
    const base = { period: "DAY" as const, productId: await pnId("PN-1001"), quantity: 500 };
    await rejects(
      setTarget(deps, fx.users.admin, {
        clientActionId: id(),
        ...base,
        effectiveFrom: "2026-09-27",
      }),
      "INVALID_INPUT",
      /hoy o una fecha futura/,
    );
    await setTarget(deps, fx.users.admin, {
      clientActionId: id(),
      ...base,
      effectiveFrom: "2026-09-28",
    });
    await rejects(
      setTarget(deps, fx.users.admin, {
        clientActionId: id(),
        ...base,
        effectiveFrom: "2026-09-28",
      }),
      "INVALID_INPUT",
      /misma fecha/,
    );
    await setTarget(deps, fx.users.admin, {
      clientActionId: id(),
      ...base,
      shiftName: "Turno 2",
      quantity: 200,
      effectiveFrom: "2026-09-28",
    });
    await rejects(
      setTarget(deps, fx.users.admin, {
        clientActionId: id(),
        ...base,
        shiftName: "Turno 9",
        effectiveFrom: "2026-09-29",
      }),
      "INVALID_INPUT",
      /No existe el turno/,
    );
    await setTarget(deps, fx.users.admin, {
      clientActionId: id(),
      ...base,
      quantity: null,
      effectiveFrom: "2026-10-01",
    });
    expect(await db.productionTarget.count()).toBe(3);
    await expect(db.$executeRawUnsafe(`DELETE FROM production_target`)).rejects.toThrow();
  });
});

describe("users (BR-37)", () => {
  it("create, role change keeps each event's role, deactivate and reset password close sessions", async () => {
    const { userId } = await createUser(deps, fx.users.admin, {
      clientActionId: id(),
      username: "Nuevo.CC",
      displayName: "Nuevo CC",
      role: "CYCLE_COUNTER",
      password: "secreta123",
    });
    const cc: Actor = { userId, role: "CYCLE_COUNTER", displayName: "Nuevo CC" };
    const r1 = await login(db, { username: "nuevo.cc", password: "secreta123" }, now);
    expect(r1.ok).toBe(true);
    const code = await create("PN-2002", 10);
    await exec(cc, code, { type: "CONFIRM_CYCLE" });

    await changeUserRole(deps, fx.users.admin, {
      clientActionId: id(),
      userId,
      role: "ADMIN",
      reason: "Cambio de área",
    });
    const sessions = await db.session.findMany({ where: { userId } });
    expect(sessions.every((s) => s.revokedAt)).toBe(true);
    const asAdmin: Actor = { ...cc, role: "ADMIN" };
    await exec(asAdmin, code, { type: "PLACE_HOLD", reason: "Porosidad" });
    const roles = await db.loadEvent.findMany({
      where: { actorId: userId },
      select: { type: true, actorRole: true },
      orderBy: { id: "asc" },
    });
    expect(roles.map((r) => [r.type, r.actorRole])).toEqual([
      ["CYCLE_SEALED", "CYCLE_COUNTER"],
      ["PROCESS_COMPLETED", "CYCLE_COUNTER"],
      ["HOLD_CREATED", "ADMIN"],
    ]);
    // BR-55: Quality can no longer be assigned.
    await rejects(
      changeUserRole(deps, fx.users.admin, {
        clientActionId: id(),
        userId,
        role: "QUALITY",
        reason: "prueba",
      }),
      "INVALID_INPUT",
    );

    await rejects(
      changeUserRole(deps, fx.users.admin, {
        clientActionId: id(),
        userId: fx.users.admin.userId,
        role: "CYCLE_COUNTER",
        reason: "prueba",
      }),
      "FORBIDDEN",
    );
    await resetUserPassword(deps, fx.users.admin, {
      clientActionId: id(),
      userId,
      password: "otra-clave-1",
    });
    expect((await login(db, { username: "nuevo.cc", password: "secreta123" }, now)).ok).toBe(false);
    expect((await login(db, { username: "nuevo.cc", password: "otra-clave-1" }, now)).ok).toBe(
      true,
    );
    await setUserActive(deps, fx.users.admin, {
      clientActionId: id(),
      userId,
      active: false,
      reason: "Baja",
    });
    expect((await login(db, { username: "nuevo.cc", password: "otra-clave-1" }, now)).ok).toBe(
      false,
    );
    // Passwords never reach the audit log.
    const log = await db.auditLog.findMany({ where: { entityId: userId } });
    expect(JSON.stringify(log, (_k, v) => (typeof v === "bigint" ? String(v) : v))).not.toMatch(
      /secreta123|otra-clave-1/,
    );
  });
});

describe("reason catalog (BR-39)", () => {
  it("requires a catalog reason once configured, keeps id + label, allows a comment", async () => {
    const code = await create("PN-2002", 50);
    // No HOLD reasons configured yet: free text still works (transition, BR-42).
    await exec(fx.users.admin, code, { type: "PLACE_HOLD", reason: "Texto libre" });
    const { reasonId } = await createReason(deps, fx.users.admin, {
      clientActionId: id(),
      category: "HOLD",
      code: "POR",
      label: "Porosidad",
    });
    const { reasonId: scrapReason } = await createReason(deps, fx.users.admin, {
      clientActionId: id(),
      category: "SCRAP",
      code: "POR",
      label: "Poro",
    });
    await rejects(
      exec(fx.users.admin, code, { type: "PLACE_HOLD", reason: "Otro texto" }),
      "INVALID_INPUT",
      /Elige un motivo/,
    );
    await rejects(
      exec(fx.users.admin, code, { type: "PLACE_HOLD", reason: "", reasonId: scrapReason }),
      "INVALID_INPUT",
      /no corresponde/,
    );
    await exec(fx.users.admin, code, {
      type: "PLACE_HOLD",
      reason: "",
      reasonId,
      comment: "Zona de la compuerta",
    });
    await updateReason(deps, fx.users.admin, {
      clientActionId: id(),
      reasonId,
      label: "Porosidad visible",
      sortOrder: 1,
    });
    const holds = await db.hold.findMany({ orderBy: { createdAt: "asc" } });
    expect(holds.map((h) => [h.reason, h.reasonId, h.comment])).toEqual([
      ["Texto libre", null, null],
      ["Porosidad", reasonId, "Zona de la compuerta"], // label kept as captured
    ]);
    await setReasonActive(deps, fx.users.admin, {
      clientActionId: id(),
      reasonId,
      active: false,
      reason: "Se unifica",
    });
    await rejects(
      exec(fx.users.admin, code, { type: "PLACE_HOLD", reason: "", reasonId }),
      "INVALID_INPUT",
      /desactivado/,
    );
    await expect(db.$executeRawUnsafe(`DELETE FROM reason`)).rejects.toThrow(/never deleted/);
  });

  it("partial rework and loss use their catalogs too", async () => {
    const code = await create("PN-2002", 50);
    const { reasonId: loss } = await createReason(deps, fx.users.admin, {
      clientActionId: id(),
      category: "LOSS",
      code: "GOLPE",
      label: "Piezas golpeadas",
    });
    const { reasonId: rw } = await createReason(deps, fx.users.admin, {
      clientActionId: id(),
      category: "REWORK",
      code: "REB",
      label: "Rebaba",
    });
    await exec(fx.users.cc, code, {
      type: "CHANGE_QUANTITY",
      newQuantity: 48,
      reasonId: loss,
      comment: "caja 3",
    });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" }); // at 200: 100 is completed
    const ev = await db.loadEvent.findFirstOrThrow({ where: { type: "QUANTITY_ADJUSTED" } });
    expect(ev.payload).toMatchObject({
      reason: "Piezas golpeadas",
      reasonId: loss,
      comment: "caja 3",
    });
    tick();
    const r = await reworkUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: (await db.load.findUniqueOrThrow({ where: { code } })).version,
      quantity: 8,
      reasonId: rw,
      comment: "lado B",
      returnToPosition: 1,
    });
    const rework = await db.rework.findFirstOrThrow({ where: { load: { code: r.childCode! } } });
    expect(rework).toMatchObject({ reason: "Rebaba", reasonId: rw, comment: "lado B" });
  });
});

describe("shift schedule versions (BR-41) and parameters", () => {
  const twelve = [1, 2, 3, 4, 5].flatMap((weekday) => [
    { weekday, name: "Día", start: "07:00", end: "19:00" },
    { weekday, name: "Noche", start: "19:00", end: "07:00" },
  ]);

  it("schedules from a future day only, validates overlaps and can cancel before it starts", async () => {
    const req = { timeZone: S.timeZone, shifts: twelve };
    await rejects(
      scheduleShiftVersion(deps, fx.users.admin, {
        clientActionId: id(),
        ...req,
        effectiveFrom: "2026-09-28",
      }),
      "INVALID_INPUT",
      /desde mañana/,
    );
    await rejects(
      scheduleShiftVersion(deps, fx.users.admin, {
        clientActionId: id(),
        ...req,
        shifts: [...twelve, { weekday: 1, name: "Extra", start: "12:00", end: "14:00" }],
        effectiveFrom: "2026-10-01",
      }),
      "INVALID_INPUT",
      /traslapa/,
    );
    const { versionId } = await scheduleShiftVersion(deps, fx.users.admin, {
      clientActionId: id(),
      ...req,
      effectiveFrom: "2026-10-01",
    });
    const history = await getShiftHistory(db);
    expect(history.map((v) => v.effectiveFrom)).toEqual(["1970-01-01", "2026-10-01"]);
    // Sessions follow the schedule in force: today still ends at 15:30, Thursday at 19:00.
    const mx = (d: number, hh: number) => zonedTimeToUtc(2026, 10, d, hh, 0, S.timeZone);
    expect(sessionExpiry(zonedTimeToUtc(2026, 9, 28, 9, 0, S.timeZone), history)).toEqual(
      zonedTimeToUtc(2026, 9, 28, 15, 30, S.timeZone),
    );
    expect(sessionExpiry(mx(1, 9), history)).toEqual(mx(1, 19));
    await cancelShiftVersion(deps, fx.users.admin, {
      clientActionId: id(),
      versionId,
      reason: "Se pospone",
    });
    expect((await getShiftHistory(db)).map((v) => v.effectiveFrom)).toEqual(["1970-01-01"]);
  });

  it("printing parameters are validated and audited", async () => {
    await rejects(
      setPrintingConfig(deps, fx.users.admin, {
        clientActionId: id(),
        value: { mode: "NETWORK_ZPL", host: null, port: 9100, dpi: 203, darkness: 0 },
      }),
      "INVALID_INPUT",
    );
    await setPrintingConfig(deps, fx.users.admin, {
      clientActionId: id(),
      value: { mode: "NETWORK_ZPL", host: "10.0.0.5", port: 9100, dpi: 300, darkness: 5 },
    });
    expect((await audits("SET_PRINTING"))[0].after).toMatchObject({ host: "10.0.0.5", dpi: 300 });
  });

  it("only ADMIN changes configuration", async () => {
    await rejects(
      createProduct(deps, fx.users.cc, {
        clientActionId: id(),
        partNumber: "X-1",
        description: "x",
        unitPrice: "1",
      }),
      "FORBIDDEN",
    );
  });
});

describe("statistics with the catalog (DG-04 closed)", () => {
  it("groups by catalog reason with its current label, apart from legacy free text", async () => {
    const { getQualityStats } = await import("@/application/queries/stats/quality");
    const a = await create("PN-2002", 10);
    const b = await create("PN-2002", 10);
    await exec(fx.users.admin, a, { type: "PLACE_HOLD", reason: "porosidad " }); // legacy text
    const { reasonId } = await createReason(deps, fx.users.admin, {
      clientActionId: id(),
      category: "HOLD",
      code: "POR",
      label: "Poros",
    });
    await exec(fx.users.admin, b, { type: "PLACE_HOLD", reason: "", reasonId });
    await updateReason(deps, fx.users.admin, {
      clientActionId: id(),
      reasonId,
      label: "Porosidad",
      sortOrder: 0,
    });
    const s = await resolveStatsScope(db, parseStatsFilters({ r: "hoy" }, "2026-09-28"), S, now);
    const q = await getQualityStats(db, s);
    expect(q.holds.reasons).toEqual(
      expect.arrayContaining([
        { label: "Porosidad", count: 1, pieces: 10, catalog: true },
        { label: "porosidad", count: 1, pieces: 10, catalog: false },
      ]),
    );
  });
});
