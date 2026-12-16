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

describe("BR-47 FG load enters the warehouse placed in its box", () => {
  it("one load → one box with all its pieces, linked; Argos' contract shows the load", async () => {
    const code = await atPreWarehouse();
    await enterWarehouse(db, fx.users.wh, code, { rack: "G/H", side: "G", position: "12" });
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    expect(load.inventoryState).toBe("WAREHOUSE");
    const boxes = await db.warehouseBox.findMany({ where: { loadId: load.id } });
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ kind: "FG", partNumber: "PN-1001", pieces: 150 });

    const contract = await warehouseContractV1(db, new Date());
    const mine = contract.boxes.filter((b) => b.loadCode === code);
    expect(mine.map((b) => `${b.side}${b.position ?? ""}`)).toEqual(["G12"]);
    expect(mine.every((b) => b.misplaced === null)).toBe(true);

    const view = (await getLoadView(db, code, fx.users.wh))!;
    expect(view.warehouseBoxes).toEqual([{ place: "G12", boxes: 1, pieces: 150 }]);
  });

  it("one box only: the old several-boxes request is refused and nothing is written", async () => {
    const code = await atPreWarehouse();
    const err = await errorOf(
      enterWarehouseUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: (await db.load.findUniqueOrThrow({ where: { code } })).version,
        boxes: [{ rack: "G/H", side: "G", position: "1", pieces: 75, copies: 2 }],
      }),
    );
    expect(err.code).toBe("INVALID_INPUT");
    expect((await db.load.findUniqueOrThrow({ where: { code } })).inventoryState).toBe(
      "PRE_WAREHOUSE",
    );
    expect(await db.warehouseBox.count()).toBe(0);
  });

  it("a rack position holds 6 boxes; a rack needs its position", async () => {
    const codes: string[] = [];
    for (let i = 0; i < 7; i++) codes.push(await atPreWarehouse());
    for (const c of codes.slice(0, 6))
      await enterWarehouse(db, fx.users.wh, c, { rack: "G/H", side: "G", position: "3" });
    expect(
      (
        await errorOf(
          enterWarehouse(db, fx.users.wh, codes[6], { rack: "G/H", side: "G", position: "3" }),
        )
      ).message,
    ).toMatch(/caben 6 cajas/);
    expect(
      (await errorOf(enterWarehouse(db, fx.users.wh, codes[6], { rack: "G/H", side: "G" })))
        .message,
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
      place: { rack: "AD21", side: "AD21", position: "" },
    };
    await Promise.allSettled([
      enterWarehouseUseCase(deps, fx.users.wh, req),
      enterWarehouseUseCase(deps, fx.users.wh, req),
    ]);
    expect(await db.warehouseBox.count()).toBe(1);
  });

  it("shipped completely → its box leaves the warehouse; partially → it stays", async () => {
    const code = await atPreWarehouse();
    await enterWarehouse(db, fx.users.wh, code, { rack: "K/L", side: "K", position: "1" });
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
    expect(await db.warehouseBox.count({ where: { removedAt: null } })).toBe(1);
    await ship(75);
    const boxes = await db.warehouseBox.findMany({ include: { movements: true } });
    expect(
      boxes.every((b) => b.removedAt !== null && /Embarcada en/.test(b.removedReason ?? "")),
    ).toBe(true);
    expect(boxes.every((b) => b.movements.some((m) => m.type === "REMOVE"))).toBe(true);
  });
});
