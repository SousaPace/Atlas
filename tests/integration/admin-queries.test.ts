import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import {
  getDashboard,
  getInventory,
  getLoadDetail,
  searchLoads,
} from "@/application/queries/admin";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

async function create(partNumber: string, so: string, quantity: number) {
  return (
    await createLoadUseCase({ db }, fx.users.cc, {
      clientActionId: id(),
      partNumber,
      shopOrderNumber: so,
      quantity,
    })
  ).code;
}
async function exec(who: Actor, code: string, command: LoadCommand) {
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return executeLoadCommand({ db }, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    command,
  });
}

describe("dashboard", () => {
  it("counts pieces by stage, holds, blocked, losses and near-warehouse loads", async () => {
    const a = await create("PN-2002", "SO-1", 100); // route 100 → 200
    const b = await create("PN-1001", "SO-2", 50);
    const c = await create("PN-1001", "SO-3", 40);
    const z = await create("PN-1001", "SO-4", 10);

    await exec(fx.users.cc, a, { type: "CHANGE_QUANTITY", newQuantity: 90, reason: "golpe" }); // loss 10
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, a, { type: "CONFIRM_LOCATION" }); // a at 200 = last step
    await exec(fx.users.admin, b, { type: "PLACE_HOLD", reason: "Porosidad" });
    await exec(fx.users.cc, c, { type: "CHANGE_QUANTITY", newQuantity: 45, reason: "sobra" });
    await exec(fx.users.cc, z, { type: "CHANGE_QUANTITY", newQuantity: 0, reason: "rotas" }); // loss 10, depleted

    const d = await getDashboard(db);
    expect(d.stages[0]).toMatchObject({ stage: "PRODUCTION", loads: 3, pieces: 90 + 50 + 40 });
    expect(d.onHold.map((r) => r.code)).toEqual([b]);
    expect(d.blocked.map((r) => r.code)).toEqual([c]);
    expect(d.nearWarehouse.map((r) => r.code)).toEqual([a]);
    expect(d.losses.weekPieces).toBe(20);
    expect(d.losses.todayPieces).toBe(20);
    expect(d.losses.weekValue).toBe(10 * 4 + 10 * 12.5);
    expect(d.recent[0].type).toBe("LOAD_DEPLETED");
  });
});

describe("global search", () => {
  it("finds by load id (scanner variants), shop order and part number", async () => {
    const a = await create("PN-1001", "SO-7788", 10);
    await create("PN-2002", "SO-9999", 10);
    expect((await searchLoads(db, "load-000001-m1")).exact).toBe(a);
    expect((await searchLoads(db, "  LOAD'000001 ")).exact).toBe(a);
    expect((await searchLoads(db, "7788")).rows.map((r) => r.code)).toEqual([a]);
    expect((await searchLoads(db, "pn-2002")).rows).toHaveLength(1);
    expect((await searchLoads(db, "SO-")).rows).toHaveLength(2);
    expect((await searchLoads(db, "")).rows).toHaveLength(0);
  });
});

describe("inventory", () => {
  it("filters and totals; depleted loads excluded unless requested", async () => {
    await create("PN-1001", "SO-1", 30);
    await create("PN-1001", "SO-1", 20);
    const z = await create("PN-2002", "SO-2", 5);
    await exec(fx.users.cc, z, { type: "CHANGE_QUANTITY", newQuantity: 0, reason: "x" });
    const inv = await getInventory(db, {});
    expect(inv.totals).toEqual({ loads: 2, pieces: 50 });
    expect(inv.byPartNumber).toEqual([{ key: "PN-1001", loads: 2, pieces: 50 }]);
    expect((await getInventory(db, { includeClosed: true })).totals.loads).toBe(3);
    expect((await getInventory(db, { partNumber: "PN-2002" })).totals.loads).toBe(0);
    expect((await getInventory(db, { process: "100" })).totals.loads).toBe(2);
    expect((await getInventory(db, { stage: "WAREHOUSE" })).totals.loads).toBe(0);
  });
});

describe("load detail", () => {
  it("returns the full immutable timeline in order with actor names and all histories", async () => {
    const code = await create("PN-1001", "SO-1", 30);
    await exec(fx.users.admin, code, { type: "PLACE_HOLD", reason: "Revisar" });
    const hold = await db.hold.findFirstOrThrow();
    await exec(fx.users.admin, code, { type: "RELEASE_HOLD", holdId: hold.id, comment: "ok" });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });

    const d = (await getLoadDetail(db, code))!;
    expect(d.timeline.map((e) => e.type)).toEqual([
      "LOAD_CREATED",
      "HOLD_CREATED",
      "HOLD_RELEASED",
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PROCESS_MOVED",
    ]);
    // BR-55: the move is the Cycle Counter's location confirmation.
    expect(d.timeline.map((e) => e.actor)).toEqual(["cc", "admin", "admin", "cc", "cc", "cc"]);
    expect(d.holds[0]).toMatchObject({
      reason: "Revisar",
      by: "admin",
      releasedBy: "admin",
      releaseComment: "ok",
    });
    expect(d.steps[0].seals[0]).toMatchObject({ type: "CYCLE", by: "cc", quantity: 30 });
    expect(d.steps[1].isCurrent).toBe(true);
    expect(d.steps[3]).toMatchObject({ label: "900 Inspección final", requiresQualitySeal: false });
  });

  it("returns null for unknown loads", async () => {
    expect(await getLoadDetail(db, "LOAD-424242")).toBeNull();
    expect(await getLoadDetail(db, "basura")).toBeNull();
  });
});
