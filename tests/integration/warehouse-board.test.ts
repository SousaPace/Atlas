import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import {
  getDockBoard,
  loadAtDockUseCase,
  recordConfirmationPrintUseCase,
  rescheduleLateShipments,
} from "@/application/dock";
import { executeLoadCommand } from "@/application/load-commands";
import { getWarehouseBoard } from "@/application/queries/warehouse-board";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
  scheduleShipmentUseCase,
} from "@/application/shipments";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { plantDateOf } from "@/domain/shifts";
import {
  enterWarehouse,
  id,
  resetDb,
  seedBasics,
  testDb,
  type Fixture,
  readyToShip,
} from "./helpers";

const db = testDb();
const deps = { db };
const TZ = "America/Mexico_City";
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  // Departments as in the ERP catalog (BR-51): 200 = finishing (120), 300 = machining (101).
  await db.process.update({ where: { code: "200" }, data: { department: 120 } });
  await db.process.update({ where: { code: "300" }, data: { department: 101 } });
});
afterAll(() => db.$disconnect());

const version = async (code: string) =>
  (await db.load.findUniqueOrThrow({ where: { code } })).version;
async function create(qty: number) {
  return (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: "PN-1001",
      shopOrderNumber: "SO-1",
      quantity: qty,
    })
  ).code;
}
async function exec(who: Actor, code: string, command: LoadCommand) {
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: await version(code),
    command,
  });
}
/** 100 → 200 → 300 → 900 (last step), sealed by Quality. */
async function toLastStep(code: string) {
  const { cc, fork } = fx.users;
  for (let i = 0; i < 3; i++) {
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fork, code, { type: "MOVE" });
  }
}
async function toPreWarehouse(code: string) {
  await toLastStep(code);
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.qa, code, { type: "SEAL_QUALITY" });
  await exec(fx.users.fork, code, { type: "MOVE" });
}
async function rejects(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}

describe("shipment schedule (BR-50)", () => {
  it("WAREHOUSE puts a draft at a dock and window, or takes it off; never a shipped one", async () => {
    const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
    const schedule = { dock: 2, date: "2026-12-16", start: "10:00", end: "11:00" };
    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      schedule,
    });
    let row = await db.shipment.findUniqueOrThrow({ where: { id: s.shipmentId } });
    expect(row.dock).toBe(2);
    expect(row.windowStart?.toISOString()).toBe("2026-12-16T16:00:00.000Z");
    expect(row.windowEnd?.toISOString()).toBe("2026-12-16T17:00:00.000Z");
    expect(
      await db.auditLog.count({ where: { action: "SHIPMENT_SCHEDULED", entityId: s.shipmentId } }),
    ).toBe(1);

    await rejects(
      scheduleShipmentUseCase(deps, fx.users.fork, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        schedule,
      }),
      "FORBIDDEN",
    );
    await rejects(
      scheduleShipmentUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        schedule: { ...schedule, dock: 5 },
      }),
      "INVALID_INPUT",
    );

    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      schedule: null,
    });
    row = await db.shipment.findUniqueOrThrow({ where: { id: s.shipmentId } });
    expect([row.dock, row.windowStart, row.windowEnd]).toEqual([null, null, null]);

    const code = await create(100);
    await toPreWarehouse(code);
    await enterWarehouse(db, fx.users.wh, code);
    const item = await addShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      loadCode: code,
      quantity: 100,
    });
    await readyToShip(deps, s.shipmentId);
    await confirmShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      expectedItems: [{ itemId: item.itemId, quantity: 100 }],
    });
    await rejects(
      scheduleShipmentUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        schedule,
      }),
      "INVALID_STATE",
    );
  });
});

describe("warehouse board (BR-50, BR-51)", () => {
  it("counts what is about to arrive, today's shipments and WIP readiness", async () => {
    const now = new Date();
    const today = plantDateOf(now, TZ);

    const atLast = await create(40);
    await toLastStep(atLast);
    const onTheWay = await create(60);
    await toPreWarehouse(onTheWay);
    const stored = await create(100);
    await toPreWarehouse(stored);
    await enterWarehouse(db, fx.users.wh, stored, [
      { rack: "AD21", side: "AD21", pieces: 50, copies: 2 },
    ]);

    const s = await createShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      customer: "Cliente A",
    });
    await addShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      loadCode: stored,
      quantity: 100,
    });
    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      schedule: { dock: 3, date: today, start: "00:01", end: "23:59" },
    });
    // a draft without schedule is only counted
    await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });

    // WIP boxes: the route of PN-1001 is 100 → 200 (dept 120) → 300 (dept 101) → 900
    const steps = await db.productRouteStep.findMany({
      where: { routeVersion: { isCurrent: true, product: { partNumber: "PN-1001" } } },
      orderBy: { sequence: "asc" },
      include: { process: true },
    });
    const seq = (code: string) => steps.find((x) => x.process.code === code)!.sequence;
    const box = (partNumber: string, wipStepSeq: number | null, pieces: number | null) =>
      db.warehouseBox.create({
        data: { kind: "WIP", partNumber, wipStepSeq, pieces, rack: "AD22", side: "AD22" },
      });
    await box("PN-1001", seq("100"), 10); // next 200 → acabado
    await box("PN-1001", seq("100"), null); // acabado, pieces unknown
    await box("PN-1001", seq("200"), 30); // next 300 → maquinado
    await box("PN-1001", seq("900"), 5); // nothing after → otro
    await box("PN-9999", 1, 7); // no route → sin dato

    const b = await getWarehouseBoard(db, now);
    expect(b.incoming.atLastStep).toEqual({ loads: 1, pieces: 40 });
    expect(b.incoming.onTheWay).toEqual({ loads: 1, pieces: 60 });
    expect(b.unscheduledDrafts).toBe(1);
    expect(b.shipments).toHaveLength(1);
    expect(b.shipments[0]).toMatchObject({
      customer: "Cliente A",
      dock: 3,
      status: "DRAFT",
      phase: "OPEN",
      boxes: 1, // one load = one box (one ticket), however it sits in the warehouse
      pieces: 100,
      loaded: 0,
      printed: false,
    });
    expect(b.wip.ACABADO).toMatchObject({ boxes: 2, pieces: 10, boxesWithoutPieces: 1 });
    expect(b.wip.ACABADO.byProcess).toEqual([
      { code: "200", name: "Granallado", boxes: 2, pieces: 10 },
    ]);
    expect(b.wip.MAQUINADO).toMatchObject({ boxes: 1, pieces: 30 });
    expect(b.wip.OTRO).toMatchObject({ boxes: 1, pieces: 5 });
    expect(b.wip.SIN_DATO).toMatchObject({ boxes: 1, pieces: 7 });
  });
});

describe("dock (BR-52)", () => {
  it("forklift scans planned loads onto the truck; the dock TV ticks them off", async () => {
    const now = new Date();
    const today = plantDateOf(now, TZ);
    const codes: string[] = [];
    for (const qty of [10, 20, 30]) {
      const c = await create(qty);
      await toPreWarehouse(c);
      await enterWarehouse(db, fx.users.wh, c);
      codes.push(c);
    }
    const s = await createShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      customer: "Cliente B",
    });
    for (const [i, c] of codes.slice(0, 2).entries()) {
      await addShipmentItemUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        loadCode: c,
        quantity: (i + 1) * 10,
      });
    }
    const load = (who: Actor, loadCode: string, dock = 1) =>
      loadAtDockUseCase(deps, who, { clientActionId: id(), dock, loadCode });

    await rejects(load(fx.users.fork, codes[0]), "INVALID_STATE"); // nothing scheduled at dock 1
    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      schedule: { dock: 1, date: today, start: "00:01", end: "23:59" },
    });

    let board = await getDockBoard(db, 1, now);
    expect(board.current).toMatchObject({ customer: "Cliente B", number: "SHP-000001" });
    expect(board.current!.items.map((i) => i.loadedAt)).toEqual([null, null]);

    expect(await load(fx.users.fork, codes[0])).toMatchObject({
      already: false,
      done: 1,
      total: 2,
    });
    expect(await load(fx.users.fork, codes[0])).toMatchObject({ already: true, done: 1 });
    // not planned for this truck: refused, nothing marked
    await rejects(load(fx.users.fork, codes[2]), "INVALID_STATE");
    await rejects(load(fx.users.qa, codes[1]), "FORBIDDEN");
    await rejects(load(fx.users.fork, codes[1], 2), "INVALID_STATE"); // dock 2 has nothing
    expect(await load(fx.users.fork, codes[1])).toMatchObject({ done: 2, total: 2 });

    board = await getDockBoard(db, 1, now);
    expect(board.current!.items.every((i) => i.loadedAt)).toBe(true);
    expect(
      await db.auditLog.count({
        where: { action: "SHIPMENT_ITEM_LOADED", entityId: s.shipmentId },
      }),
    ).toBe(2);
    const other = await getDockBoard(db, 2, now);
    expect(other.current).toBeNull();

    // nothing late or on time at a dock: it shows the nearest future shipment
    const later = await createShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      customer: "Cliente C",
    });
    const t = new Date(now.getTime() + 2 * 86_400_000);
    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: later.shipmentId,
      schedule: { dock: 2, date: plantDateOf(t, TZ), start: "08:00", end: "09:00" },
    });
    const future = await getDockBoard(db, 2, now);
    expect(future.current).toMatchObject({
      customer: "Cliente C",
      isToday: false,
      date: plantDateOf(t, TZ),
      phase: "UPCOMING",
    });
  });

  it("leaves only after every box is scanned and the sheet printed; forklift may close it", async () => {
    const today = plantDateOf(new Date(), TZ);
    const [a, b] = [await create(10), await create(20)];
    for (const c of [a, b]) {
      await toPreWarehouse(c);
      await enterWarehouse(db, fx.users.wh, c);
    }
    const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
    const item = (code: string, quantity: number) =>
      addShipmentItemUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        loadCode: code,
        quantity,
      });
    const ia = await item(a, 10);
    await scheduleShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      schedule: { dock: 2, date: today, start: "00:01", end: "23:59" },
    });
    const print = (who: Actor) =>
      recordConfirmationPrintUseCase(deps, who, { clientActionId: id(), shipmentId: s.shipmentId });
    const ship = (who: Actor, items: { itemId: string; quantity: number }[]) =>
      confirmShipmentUseCase(deps, who, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        expectedItems: items,
      });

    await rejects(print(fx.users.fork), "INVALID_STATE"); // nothing on the truck yet
    await rejects(ship(fx.users.wh, [{ itemId: ia.itemId, quantity: 10 }]), "INVALID_STATE");
    await loadAtDockUseCase(deps, fx.users.fork, { clientActionId: id(), dock: 2, loadCode: a });
    await rejects(ship(fx.users.wh, [{ itemId: ia.itemId, quantity: 10 }]), "INVALID_STATE"); // not printed
    await print(fx.users.fork);

    // a box added after printing voids the sheet: scan it and print again
    const ib = await item(b, 20);
    expect(
      (await db.shipment.findUniqueOrThrow({ where: { id: s.shipmentId } })).confirmationPrintedAt,
    ).toBeNull();
    const both = [
      { itemId: ia.itemId, quantity: 10 },
      { itemId: ib.itemId, quantity: 20 },
    ];
    await rejects(ship(fx.users.fork, both), "INVALID_STATE");
    await loadAtDockUseCase(deps, fx.users.fork, { clientActionId: id(), dock: 2, loadCode: b });
    await print(fx.users.fork);
    await rejects(ship(fx.users.qa, both), "FORBIDDEN");
    await ship(fx.users.fork, both);
    expect((await db.shipment.findUniqueOrThrow({ where: { id: s.shipmentId } })).status).toBe(
      "SHIPPED",
    );
    expect(
      await db.auditLog.count({
        where: { action: "SHIPMENT_CONFIRMATION_PRINTED", entityId: s.shipmentId },
      }),
    ).toBe(2);
  });
});

describe("late shipments (BR-53)", () => {
  it("Atlas moves a late shipment into its dock's first gap, keeps the agreed window, audits it", async () => {
    const { zonedTimeToUtc } = await import("@/domain/shifts");
    // fixed clock: 2026-12-16 12:00 plant time
    const now = zonedTimeToUtc(2026, 12, 16, 12, 0, TZ);
    const clock = { db, clock: () => now };
    const mk = async (start: string, end: string) => {
      const s = await createShipmentUseCase(clock, fx.users.wh, { clientActionId: id() });
      await scheduleShipmentUseCase(clock, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        schedule: { dock: 1, date: "2026-12-16", start, end },
      });
      return s.shipmentId;
    };
    const late = await mk("09:00", "10:00");
    await mk("12:00", "13:00");
    await mk("14:00", "15:00");

    const moved = await rescheduleLateShipments(clock);
    expect(moved).toHaveLength(1);
    const row = await db.shipment.findUniqueOrThrow({ where: { id: late } });
    expect(row.windowStart).toEqual(zonedTimeToUtc(2026, 12, 16, 13, 0, TZ));
    expect(row.windowEnd).toEqual(zonedTimeToUtc(2026, 12, 16, 14, 0, TZ));
    expect(row.originalWindowStart).toEqual(zonedTimeToUtc(2026, 12, 16, 9, 0, TZ));
    expect(
      await db.auditLog.count({ where: { action: "SHIPMENT_RESCHEDULED", entityId: late } }),
    ).toBe(1);
    expect(await rescheduleLateShipments(clock)).toHaveLength(0); // on time now: stays

    // warehouse arranges a new time with the customer: manual schedule clears the original
    await scheduleShipmentUseCase(clock, fx.users.wh, {
      clientActionId: id(),
      shipmentId: late,
      schedule: { dock: 1, date: "2026-12-16", start: "16:00", end: "17:00" },
    });
    const manual = await db.shipment.findUniqueOrThrow({ where: { id: late } });
    expect([manual.originalWindowStart, manual.originalWindowEnd]).toEqual([null, null]);
  });
});
