import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { loadAtDockUseCase, recordConfirmationPrintUseCase } from "@/application/dock";
import { executeLoadCommand } from "@/application/load-commands";
import { publishProductRoute } from "@/application/product-routes";
import { getLoadDetail } from "@/application/queries/admin";
import { getLoadView } from "@/application/queries/load-view";
import { getWarehouseBoard } from "@/application/queries/warehouse-board";
import {
  addShipmentItemUseCase,
  cancelShipmentUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
  removeShipmentItemUseCase,
  scheduleShipmentUseCase,
} from "@/application/shipments";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { plantDateOf } from "@/domain/shifts";
import {
  enterWarehouse,
  id,
  initialPrice,
  resetDb,
  seedBasics,
  testDb,
  type Fixture,
} from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;
const PN = "201-00724-001";

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  // Real catalog shape: … → CNC → 42SH000 SHIP (FINISH) at 900 (Quality flagged there).
  await db.process.createMany({
    data: [
      { code: "42TR000", name: "TRIM" },
      { code: "42MC136", name: "CNC OKUMA500 HMC#136" },
      { code: "42SH000", name: "SHIP (FINISH)" },
    ],
  });
  await db.product.create({ data: { partNumber: PN, prices: initialPrice("3") } });
  await publishProductRoute({ db }, fx.users.admin, {
    clientActionId: randomUUID(),
    partNumber: PN,
    steps: [
      { processCode: "42TR000", routingSeq: 200 },
      { processCode: "42MC136", routingSeq: 300 },
      { processCode: "42SH000", routingSeq: 900 },
    ],
  });
});
afterAll(() => db.$disconnect());

async function exec(who: Actor, code: string, command: LoadCommand) {
  const v = (await db.load.findUniqueOrThrow({ where: { code } })).version;
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    command,
    expectedVersion: v,
  });
}

async function inWarehouse() {
  const { code } = await createLoadUseCase(deps, fx.users.cc, {
    clientActionId: id(),
    partNumber: PN,
    shopOrderNumber: "SO-456798",
    quantity: 3250,
  });
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.fork, code, { type: "MOVE" });
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.qa, code, { type: "SEAL_QUALITY" }); // Quality at the CNC (BR-54)
  await exec(fx.users.fork, code, { type: "MOVE" });
  return code;
}

const shipStep = async (code: string) =>
  db.loadRouteStep.findFirstOrThrow({
    where: { load: { code }, processCodeSnapshot: "42SH000" },
  });

async function shipmentAtDock(code: string) {
  const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
  const item = await addShipmentItemUseCase(deps, fx.users.wh, {
    clientActionId: id(),
    shipmentId: s.shipmentId,
    loadCode: code,
    quantity: 3250,
  });
  await scheduleShipmentUseCase(deps, fx.users.wh, {
    clientActionId: id(),
    shipmentId: s.shipmentId,
    schedule: {
      dock: 2,
      date: plantDateOf(new Date(), "America/Mexico_City"),
      start: "00:00",
      end: "00:01",
    },
  });
  return { ...s, itemId: item.itemId };
}

const scan = (code: string) =>
  loadAtDockUseCase(deps, fx.users.fork, { clientActionId: id(), dock: 2, loadCode: code });

describe("BR-54 CNC → warehouse (FG) → SHIP at the dock", () => {
  it("Quality seals the CNC; after it the load waits for its warehouse entry, SHIP pending", async () => {
    const code = await inWarehouse();
    const load = await db.load.findUniqueOrThrow({ where: { code }, include: { steps: true } });
    const byCode = Object.fromEntries(load.steps.map((s) => [s.processCodeSnapshot, s]));
    expect(byCode["42MC136"].requiresQualitySeal).toBe(true);
    expect(byCode["42SH000"]).toMatchObject({ requiresQualitySeal: false, status: "PENDING" });
    expect(load.inventoryState).toBe("PRE_WAREHOUSE");

    const view = (await getLoadView(db, code, fx.users.wh))!;
    expect(view.stages.warehouseEntry.status).toBe("IN_PROCESS");
    expect(view.steps.find((s) => s.isShip)?.status).toBe("PENDING");

    await enterWarehouse(db, fx.users.wh, code);
    const detail = (await getLoadDetail(db, code))!;
    expect(detail.stages.warehouseEntry).toMatchObject({ status: "COMPLETED", by: "wh" });
  });

  it("the CNC counts as the last step on the warehouse board (SHIP does not)", async () => {
    const { code } = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: PN,
      shopOrderNumber: "SO-1",
      quantity: 10,
    });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.fork, code, { type: "MOVE" });
    const board = await getWarehouseBoard(db, new Date());
    expect(board.incoming.atLastStep).toEqual({ loads: 1, pieces: 10 });
  });

  it("scanning the box onto the truck fulfils SHIP; the shipment then leaves", async () => {
    const code = await inWarehouse();
    await enterWarehouse(db, fx.users.wh, code);
    const s = await shipmentAtDock(code);
    await scan(code);
    expect(await shipStep(code)).toMatchObject({ status: "COMPLETED", arrivedAt: null });
    const events = await db.loadEvent.findMany({
      where: { load: { code }, type: "SHIP_STEP_COMPLETED" },
    });
    expect(events).toHaveLength(1);
    await scan(code); // again: no second event
    expect(
      await db.loadEvent.count({ where: { load: { code }, type: "SHIP_STEP_COMPLETED" } }),
    ).toBe(1);

    const view = (await getLoadView(db, code, fx.users.wh))!;
    expect(view.stages.shipScan).toMatchObject({ by: "fork", dock: 2 });

    await recordConfirmationPrintUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
    });
    await confirmShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      expectedItems: [{ itemId: s.itemId, quantity: 3250 }],
    });
    const out = await db.load.findUniqueOrThrow({ where: { code }, include: { steps: true } });
    expect(out.inventoryState).toBe("OUT");
    expect(out.steps.every((st) => st.status === "COMPLETED")).toBe(true);
  });

  it("removing the scanned box from the shipment, or cancelling it, reopens SHIP", async () => {
    const a = await inWarehouse();
    await enterWarehouse(db, fx.users.wh, a);
    const s1 = await shipmentAtDock(a);
    await scan(a);
    await removeShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s1.shipmentId,
      itemId: s1.itemId,
    });
    expect((await shipStep(a)).status).toBe("PENDING");
    await cancelShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s1.shipmentId,
    });

    const s2 = await shipmentAtDock(a);
    await scan(a);
    expect((await shipStep(a)).status).toBe("COMPLETED");
    await cancelShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s2.shipmentId,
    });
    expect((await shipStep(a)).status).toBe("PENDING");
    expect(
      await db.loadEvent.count({ where: { load: { code: a }, type: "SHIP_STEP_REOPENED" } }),
    ).toBe(2);
  });
});
