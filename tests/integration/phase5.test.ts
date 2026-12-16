import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import {
  correctPartNumberUseCase,
  linkLoadsUseCase,
  reworkUseCase,
} from "@/application/load-operations";
import { getLoadDetail } from "@/application/queries/admin";
import { registerReturnUseCase } from "@/application/returns";
import {
  addShipmentItemUseCase,
  cancelShipmentUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "@/application/shipments";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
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
const deps = { db };
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

const version = async (code: string) =>
  (await db.load.findUniqueOrThrow({ where: { code } })).version;
async function create(qty = 200, pn = "PN-1001", so = "SO-1") {
  return (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: pn,
      shopOrderNumber: so,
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
async function rejects(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}
/** 100 → 200 → 300 → 900 → pre-warehouse → RCV → warehouse */
async function toWarehouse(code: string) {
  const { cc, wh } = fx.users;
  for (let i = 0; i < 3; i++) {
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await exec(cc, code, { type: "CONFIRM_LOCATION" });
  }
  await exec(cc, code, { type: "CONFIRM_CYCLE" });
  await enterWarehouse(db, wh, code);
}

describe("link (FORKLIFT)", () => {
  it("merges A into B keeping both ids, full genealogy and B's revision", async () => {
    const a = await create(150);
    const b = await create(210);
    const r = await linkLoadsUseCase(deps, fx.users.fork, {
      clientActionId: id(),
      sourceCode: a,
      sourceVersion: await version(a),
      targetCode: b,
      targetVersion: await version(b),
      quantity: 150,
    });
    expect(r).toMatchObject({
      source: { quantity: 0, closed: true },
      target: { quantity: 360, revision: 1 },
    });
    const lineage = await db.loadLineage.findMany({ include: { parent: true, child: true } });
    expect(
      lineage.map((l) => [l.parent.code, l.child.code, l.quantity, l.kind, l.childRevision]),
    ).toEqual([[a, b, 150, "MERGE", 1]]);
    const detail = (await getLoadDetail(db, b))!;
    expect(detail.displayCode).toBe(`${b}-m1`);
    expect(detail.lineage.parents).toEqual([
      expect.objectContaining({ code: a, quantity: 150, kind: "MERGE" }),
    ]);
    // A keeps its id and history
    const aDetail = (await getLoadDetail(db, a))!;
    expect(aDetail.timeline.map((e) => e.type)).toEqual(["LOAD_CREATED", "LOAD_LINKED"]);
    expect(aDetail.states.workflow).toBe("CLOSED");
  });

  it("stale screen, wrong role and idempotent retries", async () => {
    const a = await create(100);
    const b = await create(100);
    const req = {
      clientActionId: id(),
      sourceCode: a,
      sourceVersion: 1,
      targetCode: b,
      targetVersion: 1,
      quantity: 40,
    };
    await rejects(linkLoadsUseCase(deps, fx.users.cc, req), "FORBIDDEN");
    await linkLoadsUseCase(deps, fx.users.fork, req);
    const again = await linkLoadsUseCase(deps, fx.users.fork, req);
    expect(again.replayed).toBe(true);
    expect(await db.loadLineage.count()).toBe(1);
    await rejects(
      linkLoadsUseCase(deps, fx.users.fork, { ...req, clientActionId: id() }),
      "STALE_STATE",
    );
  });
});

describe("rework", () => {
  it("full rework appends REWORK steps with a rework record", async () => {
    const code = await create(100);
    await toWarehouse(code);
    await rejects(
      reworkUseCase(deps, fx.users.cc, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: await version(code),
        quantity: 100,
        reason: "x",
        returnToPosition: 3,
      }),
      "FORBIDDEN",
    );
    const r = await reworkUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      quantity: 100,
      reason: "Rayas",
      returnToPosition: 3,
    });
    expect(r).toMatchObject({ mode: "FULL", childCode: null });
    const load = await db.load.findUniqueOrThrow({
      where: { code },
      include: { steps: { orderBy: { position: "asc" } }, reworks: true },
    });
    expect(load).toMatchObject({
      inventoryState: "PRODUCTION",
      qualityState: "REWORK",
      workflowState: "IN_PROCESS",
    });
    expect(load.steps.map((s) => [s.processCodeSnapshot, s.kind, s.status])).toEqual([
      ["100", "NORMAL", "COMPLETED"],
      ["200", "NORMAL", "COMPLETED"],
      ["300", "NORMAL", "COMPLETED"],
      ["900", "NORMAL", "COMPLETED"],
      ["300", "REWORK", "IN_PROCESS"],
      ["900", "REWORK", "PENDING"],
    ]);
    expect(load.reworks[0]).toMatchObject({
      status: "IN_PROGRESS",
      reason: "Rayas",
      requestedById: fx.users.admin.userId,
      administrative: true, // BR-55: only administration starts reworks
    });
    // finish the rework route (BR-55: the CC confirms where the rework starts) → rework
    // completed → warehouse entry → warehouse (no digital RCV)
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    expect((await db.rework.findFirstOrThrow()).status).toBe("COMPLETED");
    expect((await db.load.findUniqueOrThrow({ where: { code } })).inventoryState).toBe(
      "PRE_WAREHOUSE",
    );
    await enterWarehouse(db, fx.users.wh, code);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).inventoryState).toBe("WAREHOUSE");
  });

  it("partial rework creates LOAD-…-R1 (then -R2) with its own route and genealogy", async () => {
    const code = await create(200);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" }); // at 300
    const r1 = await reworkUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      quantity: 50,
      reason: "Rebaba",
      returnToPosition: 2,
    });
    const r2 = await reworkUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      quantity: 10,
      reason: "Golpe",
      returnToPosition: 1,
    });
    expect(r1).toMatchObject({ mode: "SPLIT", childCode: `${code}-R1` });
    expect(r2.childCode).toBe(`${code}-R2`);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).quantity).toBe(140);

    const child = await db.load.findUniqueOrThrow({
      where: { code: `${code}-R1` },
      include: {
        steps: { orderBy: { position: "asc" } },
        reworks: true,
        events: { orderBy: { id: "asc" } },
      },
    });
    expect(child).toMatchObject({
      quantity: 50,
      qualityState: "REWORK",
      inventoryState: "PRODUCTION",
    });
    expect(child.steps.map((s) => [s.processCodeSnapshot, s.kind])).toEqual([
      ["200", "REWORK"],
      ["300", "REWORK"],
      ["900", "REWORK"],
    ]);
    expect(child.reworks[0]).toMatchObject({
      quantity: 50,
      reason: "Rebaba",
      administrative: true, // BR-55
    });
    expect(child.events.map((e) => e.type)).toEqual(["LOAD_SPLIT_CREATED", "REWORK_STARTED"]);
    const admRework = await db.rework.findFirstOrThrow({ where: { load: { code: `${code}-R2` } } });
    expect(admRework.administrative).toBe(true);

    const parentDetail = (await getLoadDetail(db, code))!;
    expect(parentDetail.lineage.children.map((c) => [c.code, c.quantity, c.kind])).toEqual([
      [`${code}-R1`, 50, "SPLIT"],
      [`${code}-R2`, 10, "SPLIT"],
    ]);
    const childDetail = (await getLoadDetail(db, `${code}-R1`))!;
    expect(childDetail.lineage.parents).toEqual([
      expect.objectContaining({ code, quantity: 50, kind: "SPLIT" }),
    ]);
    // the child is scannable and operable like any load (BR-55: confirm where it is, then count)
    await exec(fx.users.cc, `${code}-R1`, { type: "CONFIRM_LOCATION" });
    await exec(fx.users.cc, `${code}-R1`, { type: "CONFIRM_CYCLE" });
  });
});

describe("scrap", () => {
  it("records scrap rows linked to their event; hold resolution to scrap is explicit", async () => {
    const code = await create(100);
    await exec(fx.users.admin, code, { type: "RECORD_SCRAP", quantity: 10, reason: "Rechupe" });
    await exec(fx.users.cc, code, { type: "PLACE_HOLD", reason: "Porosidad" });
    await rejects(
      exec(fx.users.admin, code, { type: "RECORD_SCRAP", quantity: 5, reason: "x" }),
      "LOAD_ON_HOLD",
    );
    const hold = await db.hold.findFirstOrThrow();
    await exec(fx.users.admin, code, {
      type: "RESOLVE_HOLD_TO_SCRAP",
      holdId: hold.id,
      quantity: 90,
      reason: "Todo poroso",
    });
    const scraps = await db.scrapRecord.findMany({ orderBy: { createdAt: "asc" } });
    expect(scraps.map((s) => [s.quantity, s.holdId])).toEqual([
      [10, null],
      [90, hold.id],
    ]);
    expect(await db.hold.findFirstOrThrow()).toMatchObject({
      releaseResolution: "SCRAP",
      releasedById: fx.users.admin.userId,
    });
    expect(await db.load.findUniqueOrThrow({ where: { code } })).toMatchObject({
      quantity: 0,
      workflowState: "DEPLETED",
      qualityState: "SCRAP",
    });
  });
});

describe("PN correction (BR-11)", () => {
  it("ADMIN changes the PN with audit; the frozen route stays", async () => {
    const code = await create(100);
    const before = await db.loadRouteStep.findMany({
      where: { load: { code } },
      orderBy: { position: "asc" },
    });
    await rejects(
      correctPartNumberUseCase(deps, fx.users.cc, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: 1,
        partNumber: "PN-2002",
        reason: "x",
      }),
      "FORBIDDEN",
    );
    await correctPartNumberUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: 1,
      partNumber: "PN-2002",
      reason: "Etiqueta equivocada",
    });
    const load = await db.load.findUniqueOrThrow({ where: { code }, include: { product: true } });
    expect(load.product.partNumber).toBe("PN-2002");
    expect(
      await db.loadRouteStep.findMany({ where: { load: { code } }, orderBy: { position: "asc" } }),
    ).toEqual(before);
    const ev = await db.loadEvent.findFirstOrThrow({ where: { type: "PN_CORRECTED" } });
    expect(ev.payload).toMatchObject({
      from: "PN-1001",
      to: "PN-2002",
      reason: "Etiqueta equivocada",
    });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "CORRECT_PART_NUMBER" } });
    expect(audit.before).toMatchObject({ partNumber: "PN-1001" });
    expect(audit.after).toMatchObject({ partNumber: "PN-2002" });
  });
});

describe("shipments (BR-13, BR-24) and returns (BR-14)", () => {
  async function shipped(qty: number, shipQty: number) {
    const code = await create(qty);
    await toWarehouse(code);
    const s = await createShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      customer: "Cliente A",
    });
    const item = await addShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      loadCode: code,
      quantity: shipQty,
    });
    await readyToShip(deps, s.shipmentId);
    await confirmShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      expectedItems: [{ itemId: item.itemId, quantity: shipQty }],
    });
    return { code, shipment: s, itemId: item.itemId };
  }

  it("partial shipment keeps the remainder; price frozen at confirmation; FOB immutable", async () => {
    const { code, shipment, itemId } = await shipped(500, 300);
    expect(shipment.number).toBe("SHP-000001");
    expect(await db.load.findUniqueOrThrow({ where: { code } })).toMatchObject({
      quantity: 200,
      inventoryState: "WAREHOUSE",
      shipmentState: "PARTIALLY_SHIPPED",
    });
    const item = await db.shipmentItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(item.unitPriceSnapshot?.toString()).toBe("12.5");
    expect(item.valueSnapshot?.toString()).toBe("3750");
    // price change later does NOT recalculate history
    const pn = await db.product.findUniqueOrThrow({ where: { partNumber: "PN-1001" } });
    await db.productPrice.create({
      data: { productId: pn.id, unitPrice: "99", effectiveFrom: new Date() },
    });
    expect(
      (
        await db.shipmentItem.findUniqueOrThrow({ where: { id: itemId } })
      ).valueSnapshot?.toString(),
    ).toBe("3750");
    // FOB: no reopening or editing a shipped shipment, even directly in the DB
    await expect(db.$executeRawUnsafe(`UPDATE shipment SET status = 'DRAFT'`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await expect(db.$executeRawUnsafe(`UPDATE shipment_item SET quantity = 1`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await rejects(
      addShipmentItemUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: shipment.shipmentId,
        loadCode: code,
        quantity: 1,
      }),
      "INVALID_STATE",
    );
  });

  it("drafts cannot over-reserve a load; stale confirmations are rejected; cancel keeps the record", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const s1 = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
    const s2 = await createShipmentUseCase(deps, fx.users.admin, { clientActionId: id() });
    const i1 = await addShipmentItemUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s1.shipmentId,
      loadCode: code,
      quantity: 70,
    });
    await rejects(
      addShipmentItemUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s2.shipmentId,
        loadCode: code,
        quantity: 31,
      }),
      "INVALID_INPUT",
    );
    await rejects(
      confirmShipmentUseCase(deps, fx.users.wh, {
        clientActionId: id(),
        shipmentId: s1.shipmentId,
        expectedItems: [{ itemId: i1.itemId, quantity: 60 }],
      }),
      "STALE_STATE",
    );
    await rejects(
      createShipmentUseCase(deps, fx.users.fork, { clientActionId: id() }),
      "FORBIDDEN",
    );
    await cancelShipmentUseCase(deps, fx.users.wh, {
      clientActionId: id(),
      shipmentId: s1.shipmentId,
    });
    expect(await db.shipment.findUniqueOrThrow({ where: { id: s1.shipmentId } })).toMatchObject({
      status: "CANCELLED",
    });
    expect(await db.load.findUniqueOrThrow({ where: { code } })).toMatchObject({ quantity: 100 });
  });

  it("partial returns become new RETURN loads linked to load + shipment; never above shipped", async () => {
    const { code, itemId } = await shipped(500, 500);
    expect(await db.load.findUniqueOrThrow({ where: { code } })).toMatchObject({
      quantity: 0,
      inventoryState: "OUT",
      workflowState: "CLOSED",
    });

    await rejects(
      registerReturnUseCase(deps, fx.users.cc, {
        // BR-55: Warehouse and Admin register returns
        clientActionId: id(),
        shipmentItemId: itemId,
        quantity: 80,
        reason: "RMA",
      }),
      "FORBIDDEN",
    );
    const r1 = await registerReturnUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      shipmentItemId: itemId,
      quantity: 80,
      reason: "RMA",
      notes: "poros",
    });
    expect(r1.returnLoadCode).toBe(`RETURN-${code}-R1`);
    const r2 = await registerReturnUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      shipmentItemId: itemId,
      quantity: 420,
      reason: "PHYSICAL_EXCHANGE",
    });
    expect(r2.returnLoadCode).toBe(`RETURN-${code}-R2`);
    await rejects(
      registerReturnUseCase(deps, fx.users.admin, {
        clientActionId: id(),
        shipmentItemId: itemId,
        quantity: 1,
        reason: "OTHER",
      }),
      "INVALID_INPUT",
    );

    // original stays closed, with the history of what came back
    const orig = (await getLoadDetail(db, code))!;
    expect(orig.states).toMatchObject({ workflow: "CLOSED", inventory: "OUT" });
    expect(orig.timeline.filter((e) => e.type === "RETURN_RECEIVED")).toHaveLength(2);
    expect(orig.lineage.children.map((c) => [c.code, c.kind])).toEqual([
      [`RETURN-${code}-R1`, "RETURN"],
      [`RETURN-${code}-R2`, "RETURN"],
    ]);

    const ret = await db.load.findUniqueOrThrow({
      where: { code: r1.returnLoadCode },
      include: { holds: true, returnedAs: true },
    });
    expect(ret).toMatchObject({
      quantity: 80,
      inventoryState: "PRE_WAREHOUSE",
      qualityState: "HOLD",
    });
    expect(ret.returnedAs).toMatchObject({
      originalLoadId: expect.any(String),
      resolution: "PENDING",
      holdId: ret.holds[0].id,
    });

    // RMA → SCRAP (explicit) and PHYSICAL_EXCHANGE → RESTOCK → RCV → warehouse
    await exec(fx.users.admin, r1.returnLoadCode, {
      type: "DISPOSITION_RETURN",
      resolution: "SCRAP",
      note: "RMA chatarra",
    });
    expect(await db.load.findUniqueOrThrow({ where: { code: r1.returnLoadCode } })).toMatchObject({
      quantity: 0,
      workflowState: "DEPLETED",
      qualityState: "SCRAP",
    });
    await exec(fx.users.admin, r2.returnLoadCode, {
      type: "DISPOSITION_RETURN",
      resolution: "RESTOCK",
      note: "OK",
    });
    await enterWarehouse(db, fx.users.wh, r2.returnLoadCode); // no digital RCV
    const returns = await db.customerReturn.findMany({ orderBy: { createdAt: "asc" } });
    expect(returns.map((x) => x.resolution)).toEqual(["SCRAP", "RESTOCK"]);
  });

  it("the database itself refuses returns above the shipped quantity", async () => {
    const { itemId } = await shipped(100, 100);
    await registerReturnUseCase(deps, fx.users.admin, {
      clientActionId: id(),
      shipmentItemId: itemId,
      quantity: 100,
      reason: "OTHER",
    });
    const anyLoad = await db.load.findFirstOrThrow({ where: { code: { startsWith: "RETURN-" } } });
    await expect(
      db.$executeRawUnsafe(
        `INSERT INTO customer_return (id, shipment_item_id, original_load_id, resulting_load_id, quantity, reason, created_by_id)
         VALUES (gen_random_uuid(), '${itemId}', '${anyLoad.id}', '${anyLoad.id}', 1, 'OTHER', '${fx.users.admin.userId}')`,
      ),
    ).rejects.toThrow(/RETURN_RULE/);
  });
});
