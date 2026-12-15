import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { getLoadView } from "@/application/queries/load-view";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "@/application/shipments";
import { warehouseContractV1 } from "@/application/warehouse";
import { enterWarehouseUseCase } from "@/application/warehouse-entry";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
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
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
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
/** A load of 150 in pre-warehouse (100 → 200 → 300 → 900 → pre-warehouse). */
async function atPreWarehouse() {
  const { code } = await createLoadUseCase(deps, fx.users.cc, {
    clientActionId: id(),
    partNumber: fx.partNumber,
    shopOrderNumber: "SO-9001",
    quantity: 150,
  });
  for (let i = 0; i < 3; i++) {
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.fork, code, { type: "MOVE" });
  }
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.qa, code, { type: "SEAL_QUALITY" });
  await exec(fx.users.fork, code, { type: "MOVE" });
  return code;
}
async function errorOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  return e as DomainError;
}

describe("BR-47 FG load enters the warehouse placed in boxes", () => {
  it("one load → several boxes in several places, all linked; Argos' contract shows the load", async () => {
    const code = await atPreWarehouse();
    await enterWarehouse(db, fx.users.wh, code, [
      { rack: "G/H", side: "G", position: "12", pieces: 50, copies: 2 },
      { rack: "AD21", side: "AD21", pieces: 50, copies: 1 },
    ]);
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    expect(load.inventoryState).toBe("WAREHOUSE");
    const boxes = await db.warehouseBox.findMany({ where: { loadId: load.id } });
    expect(boxes).toHaveLength(3);
    expect(boxes.every((b) => b.kind === "FG" && b.partNumber === "PN-1001")).toBe(true);
    expect(boxes.reduce((a, b) => a + (b.pieces ?? 0), 0)).toBe(150);

    const contract = await warehouseContractV1(db, new Date());
    const mine = contract.boxes.filter((b) => b.loadCode === code);
    expect(mine.map((b) => `${b.side}${b.position ?? ""}`).sort()).toEqual(["AD21", "G12", "G12"]);
    expect(mine.every((b) => b.misplaced === null)).toBe(true);

    const view = (await getLoadView(db, code, fx.users.wh))!;
    expect(view.warehouseBoxes).toEqual([
      { place: "AD21", boxes: 1, pieces: 50 },
      { place: "G12", boxes: 2, pieces: 100 },
    ]);
  });

  it("the boxes must hold exactly the load's pieces; nothing is written otherwise", async () => {
    const code = await atPreWarehouse();
    const err = await errorOf(
      enterWarehouse(db, fx.users.wh, code, [
        { rack: "G/H", side: "G", position: "1", pieces: 50, copies: 2 },
      ]),
    );
    expect(err.message).toMatch(/suman 100 piezas .* tiene 150/);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).inventoryState).toBe(
      "PRE_WAREHOUSE",
    );
    expect(await db.warehouseBox.count()).toBe(0);
  });

  it("a rack position holds 6 boxes; a rack needs its position", async () => {
    const code = await atPreWarehouse();
    expect(
      (
        await errorOf(
          enterWarehouse(db, fx.users.wh, code, [
            { rack: "G/H", side: "G", position: "3", pieces: 15, copies: 7 },
            { rack: "AD21", side: "AD21", pieces: 45, copies: 1 },
          ]),
        )
      ).message,
    ).toMatch(/caben 6 cajas/);
    expect(
      (
        await errorOf(
          enterWarehouse(db, fx.users.wh, code, [
            { rack: "G/H", side: "G", pieces: 150, copies: 1 },
          ]),
        )
      ).message,
    ).toMatch(/posición/);
  });

  it("no way in without boxes: the plain command is refused; same role and HOLD rules", async () => {
    const code = await atPreWarehouse();
    expect(
      (await errorOf(exec(fx.users.wh, code, { type: "ENTER_WAREHOUSE" } as never))).code,
    ).toBe("INVALID_INPUT");
    expect((await errorOf(enterWarehouse(db, fx.users.cc, code))).code).toBe("FORBIDDEN");
    await exec(fx.users.qa, code, { type: "PLACE_HOLD", reason: "revisar" });
    expect((await errorOf(enterWarehouse(db, fx.users.wh, code))).code).toBe("LOAD_ON_HOLD");
  });

  it("a repeated request (same action id) places the boxes once", async () => {
    const code = await atPreWarehouse();
    const req = {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: (await db.load.findUniqueOrThrow({ where: { code } })).version,
      boxes: [{ rack: "AD21", side: "AD21", position: "", pieces: 150, copies: 1 }],
    };
    await Promise.allSettled([
      enterWarehouseUseCase(deps, fx.users.wh, req),
      enterWarehouseUseCase(deps, fx.users.wh, req),
    ]);
    expect(await db.warehouseBox.count()).toBe(1);
  });

  it("shipped completely → its boxes leave the warehouse; partially → they stay", async () => {
    const code = await atPreWarehouse();
    await enterWarehouse(db, fx.users.wh, code, [
      { rack: "K/L", side: "K", position: "1", pieces: 75, copies: 2 },
    ]);
    const ship = async (quantity: number) => {
      const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
      const item = await addShipmentItemUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        loadCode: code,
        quantity,
      });
      await readyToShip(deps, s.shipmentId);
      await confirmShipmentUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s.shipmentId,
        expectedItems: [{ itemId: item.itemId, quantity }],
      });
    };
    await ship(75);
    expect(await db.warehouseBox.count({ where: { removedAt: null } })).toBe(2);
    await ship(75);
    const boxes = await db.warehouseBox.findMany({ include: { movements: true } });
    expect(
      boxes.every((b) => b.removedAt !== null && /Embarcada en/.test(b.removedReason ?? "")),
    ).toBe(true);
    expect(boxes.every((b) => b.movements.some((m) => m.type === "REMOVE"))).toBe(true);
  });
});
