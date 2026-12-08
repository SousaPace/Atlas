import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  upsertLocation,
} from "@/application/inventory";
import { executeLoadCommand } from "@/application/load-commands";
import {
  correctPartNumberUseCase,
  linkLoadsUseCase,
  reworkUseCase,
} from "@/application/load-operations";
import { registerReturnUseCase } from "@/application/returns";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "@/application/shipments";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

/**
 * Phase 9 (docs/DESIGN.md §13): every critical operation under double taps, network retries,
 * two devices and stale screens. Invariants, for every operation:
 * - DUPLICATE: the same request (same client_action_id) sent N times at once has ONE effect.
 * - COMPETING: different requests built from the same screen → at most one wins; the others
 *   are rejected (STALE_STATE or a domain rule) and nothing is half-applied.
 * - Quantities never go negative and are never applied twice.
 */
const db = testDb();
const deps = { db };
let fx: Fixture;
const N = 4;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

const load = (code: string) => db.load.findUniqueOrThrow({ where: { code } });
const version = async (code: string) => (await load(code)).version;
const create = async (quantity = 150) =>
  (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-1",
      quantity,
    })
  ).code;
async function exec(who: Actor, code: string, command: LoadCommand) {
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: await version(code),
    command,
  });
}
async function toStep(code: string, steps: number) {
  for (let i = 0; i < steps; i++) {
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.fork, code, { type: "MOVE" });
  }
}
/** 100 → 200 → 300 → 900 (CC + Quality) → pre-warehouse. */
async function toPreWarehouse(code: string) {
  await toStep(code, 3);
  await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  await exec(fx.users.qa, code, { type: "SEAL_QUALITY" });
  await exec(fx.users.fork, code, { type: "MOVE" });
}
async function toWarehouse(code: string) {
  await toPreWarehouse(code);
  await exec(fx.users.wh, code, { type: "ENTER_WAREHOUSE" });
}

/** Fires the SAME request N times at once: all must answer, exactly one effect. */
async function duplicates<T>(fn: () => Promise<T>): Promise<T[]> {
  const results = await Promise.allSettled(Array.from({ length: N }, fn));
  const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  expect(failed.map((f) => String(f.reason))).toEqual([]);
  return (results as PromiseFulfilledResult<T>[]).map((r) => r.value);
}
/** Fires DIFFERENT requests at once: returns winners and the rejection codes of the rest. */
async function compete(fns: (() => Promise<unknown>)[]) {
  const results = await Promise.allSettled(fns.map((f) => f()));
  const codes = results
    .filter((r) => r.status === "rejected")
    .map((r) => {
      const e = (r as PromiseRejectedResult).reason;
      expect(e).toBeInstanceOf(DomainError);
      return (e as DomainError).code;
    });
  return { won: results.filter((r) => r.status === "fulfilled").length, codes };
}

type LoadCase = {
  name: string;
  who: () => Actor;
  rival: () => Actor;
  prepare: (code: string) => Promise<unknown>;
  command: (code: string) => Promise<LoadCommand> | LoadCommand;
  /** Checked after the duplicate race (the command ran exactly once). */
  once: (code: string) => Promise<void>;
};

const eventCount = async (code: string, type: string) =>
  db.loadEvent.count({ where: { load: { code }, type } });
const openHoldId = async (code: string) =>
  (await db.hold.findFirstOrThrow({ where: { load: { code }, releasedAt: null } })).id;

const LOAD_CASES: LoadCase[] = [
  {
    name: "CONFIRM_CYCLE (CC seal)",
    who: () => fx.users.cc,
    rival: () => fx.users.cc2,
    prepare: async () => {},
    command: () => ({ type: "CONFIRM_CYCLE" }),
    once: async (code) => expect(await db.seal.count({ where: { load: { code } } })).toBe(1),
  },
  {
    name: "CHANGE_QUANTITY (decrease)",
    who: () => fx.users.cc,
    rival: () => fx.users.cc2,
    prepare: async () => {},
    command: () => ({ type: "CHANGE_QUANTITY", newQuantity: 140, reason: "rebaba" }),
    once: async (code) => {
      expect((await load(code)).quantity).toBe(140);
      expect(await eventCount(code, "QUANTITY_ADJUSTED")).toBe(1);
    },
  },
  {
    name: "SEAL_QUALITY",
    who: () => fx.users.qa,
    rival: () => fx.users.qa,
    prepare: async (code) => {
      await toStep(code, 3);
      await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    },
    command: () => ({ type: "SEAL_QUALITY" }),
    once: async (code) =>
      expect(await db.seal.count({ where: { load: { code }, type: "QUALITY" } })).toBe(1),
  },
  {
    name: "MOVE (forklift)",
    who: () => fx.users.fork,
    rival: () => fx.users.fork,
    prepare: (code) => exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }),
    command: () => ({ type: "MOVE" }),
    once: async (code) => {
      expect(await eventCount(code, "PROCESS_MOVED")).toBe(1);
      const steps = await db.loadRouteStep.findMany({
        where: { load: { code } },
        orderBy: { position: "asc" },
      });
      expect(steps.map((s) => s.status)).toEqual(["COMPLETED", "IN_PROCESS", "PENDING", "PENDING"]);
    },
  },
  {
    name: "PLACE_HOLD",
    who: () => fx.users.qa,
    rival: () => fx.users.cc,
    prepare: async () => {},
    command: () => ({ type: "PLACE_HOLD", reason: "revisión" }),
    once: async (code) => expect(await db.hold.count({ where: { load: { code } } })).toBe(1),
  },
  {
    name: "RELEASE_HOLD",
    who: () => fx.users.qa,
    rival: () => fx.users.qa,
    prepare: (code) => exec(fx.users.qa, code, { type: "PLACE_HOLD", reason: "revisión" }),
    command: async (code) => ({
      type: "RELEASE_HOLD",
      holdId: await openHoldId(code),
      comment: "ok",
    }),
    once: async (code) => {
      expect(await db.hold.count({ where: { load: { code }, releasedAt: null } })).toBe(0);
      expect(await eventCount(code, "HOLD_RELEASED")).toBe(1);
    },
  },
  {
    name: "RECORD_SCRAP",
    who: () => fx.users.qa,
    rival: () => fx.users.qa,
    prepare: async () => {},
    command: () => ({ type: "RECORD_SCRAP", quantity: 10, reason: "golpe" }),
    once: async (code) => {
      expect((await load(code)).quantity).toBe(140);
      expect(await db.scrapRecord.count({ where: { load: { code } } })).toBe(1);
    },
  },
  {
    name: "ENTER_WAREHOUSE",
    who: () => fx.users.wh,
    rival: () => fx.users.wh,
    prepare: toPreWarehouse,
    command: () => ({ type: "ENTER_WAREHOUSE" }),
    once: async (code) => {
      expect((await load(code)).inventoryState).toBe("WAREHOUSE");
      expect(await eventCount(code, "WAREHOUSE_ENTERED")).toBe(1);
    },
  },
];

describe.each(LOAD_CASES)("$name", (c) => {
  it("duplicate requests at once → one effect, one version, one audit row", async () => {
    const code = await create();
    await c.prepare(code);
    const before = await load(code);
    const audits = await db.auditLog.count({ where: { entityId: before.id } });
    const req = {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: before.version,
      command: await c.command(code),
    };
    const results = await duplicates(() => executeLoadCommand(deps, c.who(), req));
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.version))).toEqual(new Set([before.version + 1]));
    expect(await version(code)).toBe(before.version + 1);
    expect(await db.auditLog.count({ where: { entityId: before.id } })).toBe(audits + 1);
    await c.once(code);
  });

  it("two devices on the same screen → at most one wins, the other must refresh", async () => {
    const code = await create();
    await c.prepare(code);
    const before = await load(code);
    const command = await c.command(code);
    const send = (who: Actor) => () =>
      executeLoadCommand(deps, who, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: before.version,
        command,
      });
    const r = await compete([send(c.who()), send(c.rival())]);
    expect(r.won).toBe(1);
    expect(r.codes).toEqual(["STALE_STATE"]);
    expect(await version(code)).toBe(before.version + 1);
    await c.once(code);
  });
});

describe("CREATE_LOAD", () => {
  it("duplicate requests at once create one load with one ticket number", async () => {
    const req = {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-9",
      quantity: 10,
    };
    const results = await duplicates(() => createLoadUseCase(deps, fx.users.cc, req));
    expect(new Set(results.map((r) => r.code)).size).toBe(1);
    expect(await db.load.count()).toBe(1);
    expect(await db.loadEvent.count({ where: { type: "LOAD_CREATED" } })).toBe(1);
  });

  it("loads created at once under a NEW shop order: all succeed with distinct codes", async () => {
    const codes = await Promise.all(Array.from({ length: 6 }, () => create(10)));
    expect([...codes].sort()).toEqual(
      Array.from({ length: 6 }, (_, i) => `LOAD-${String(i + 1).padStart(6, "0")}`),
    );
    expect(await db.shopOrder.count()).toBe(1);
  });
});

describe("LINK_LOADS", () => {
  it("duplicate requests at once move the pieces once", async () => {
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
    await duplicates(() => linkLoadsUseCase(deps, fx.users.fork, req));
    expect(await db.loadLineage.count()).toBe(1);
    expect([(await load(a)).quantity, (await load(b)).quantity]).toEqual([60, 140]);
  });

  it("two forklifts taking from the same load at once → one wins, no pieces created", async () => {
    const a = await create(100);
    const b = await create(100);
    const c = await create(100);
    const link = (target: string) => () =>
      linkLoadsUseCase(deps, fx.users.fork, {
        clientActionId: id(),
        sourceCode: a,
        sourceVersion: 1,
        targetCode: target,
        targetVersion: 1,
        quantity: 80,
      });
    const r = await compete([link(b), link(c)]);
    expect(r).toEqual({ won: 1, codes: ["STALE_STATE"] });
    const total = (await db.load.findMany()).reduce((s, l) => s + l.quantity, 0);
    expect(total).toBe(300);
    expect((await load(a)).quantity).toBe(20);
  });
});

describe("REWORK", () => {
  it("duplicate partial rework requests at once create one child load", async () => {
    const code = await create(200);
    await toWarehouse(code);
    const req = {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      quantity: 50,
      reason: "Rebaba",
      returnToPosition: 2,
    };
    await duplicates(() => reworkUseCase(deps, fx.users.qa, req));
    expect(await db.rework.count()).toBe(1);
    expect(await db.load.count()).toBe(2);
    expect((await load(code)).quantity).toBe(150);
  });

  it("two partial reworks from the same screen → one wins", async () => {
    const code = await create(200);
    await toWarehouse(code);
    const v = await version(code);
    const rework = (who: Actor) => () =>
      reworkUseCase(deps, who, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: v,
        quantity: 150,
        reason: "Rebaba",
        returnToPosition: 2,
      });
    const r = await compete([rework(fx.users.qa), rework(fx.users.admin)]);
    expect(r).toEqual({ won: 1, codes: ["STALE_STATE"] });
    const total = (await db.load.findMany()).reduce((s, l) => s + l.quantity, 0);
    expect(total).toBe(200);
  });
});

describe("CORRECT_PART_NUMBER", () => {
  it("duplicate requests at once correct once; a competing correction must refresh", async () => {
    const code = await create(100);
    const req = {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: 1,
      partNumber: "PN-2002",
      reason: "Etiqueta equivocada",
    };
    await duplicates(() => correctPartNumberUseCase(deps, fx.users.admin, req));
    expect(await eventCount(code, "PN_CORRECTED")).toBe(1);
    expect(await version(code)).toBe(2);

    const other = await create(100);
    const fix = (pn: string) => () =>
      correctPartNumberUseCase(deps, fx.users.admin, {
        clientActionId: id(),
        loadCode: other,
        expectedVersion: 1,
        partNumber: pn,
        reason: "x",
      });
    expect(await compete([fix("PN-2002"), fix("PN-2002")])).toEqual({
      won: 1,
      codes: ["STALE_STATE"],
    });
  });
});

describe("shipments and returns", () => {
  async function draft(code: string, quantity: number, who = fx.users.wh) {
    const s = await createShipmentUseCase(deps, who, { clientActionId: id() });
    const item = await addShipmentItemUseCase(deps, who, {
      clientActionId: id(),
      shipmentId: s.shipmentId,
      loadCode: code,
      quantity,
    });
    return { shipmentId: s.shipmentId, itemId: item.itemId };
  }
  const confirm = (d: { shipmentId: string; itemId: string }, quantity: number, who: Actor) =>
    confirmShipmentUseCase(deps, who, {
      clientActionId: id(),
      shipmentId: d.shipmentId,
      expectedItems: [{ itemId: d.itemId, quantity }],
    });

  it("ADD_SHIPMENT_ITEM duplicates reserve once", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
    const req = { clientActionId: id(), shipmentId: s.shipmentId, loadCode: code, quantity: 60 };
    await duplicates(() => addShipmentItemUseCase(deps, fx.users.wh, req));
    expect(await db.shipmentItem.count()).toBe(1);
  });

  it("CONFIRM_SHIPMENT duplicates take the pieces out once", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const d = await draft(code, 60);
    const req = {
      clientActionId: id(),
      shipmentId: d.shipmentId,
      expectedItems: [{ itemId: d.itemId, quantity: 60 }],
    };
    await duplicates(() => confirmShipmentUseCase(deps, fx.users.wh, req));
    expect((await load(code)).quantity).toBe(40);
    expect(await eventCount(code, "SHIPMENT_COMPLETED")).toBe(1);
    expect((await db.shipment.findUniqueOrThrow({ where: { id: d.shipmentId } })).status).toBe(
      "SHIPPED",
    );
  });

  it("two drafts of the same load confirmed at once keep the piece count exact", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const d1 = await draft(code, 70);
    const d2 = await draft(code, 30, fx.users.admin);
    const r = await compete([
      () => confirm(d1, 70, fx.users.wh),
      () => confirm(d2, 30, fx.users.admin),
    ]);
    expect(r.won).toBeGreaterThanOrEqual(1);
    const after = await load(code);
    const shipped = await db.shipmentItem.aggregate({
      _sum: { quantity: true },
      where: { shipment: { status: "SHIPPED" } },
    });
    expect(after.quantity).toBeGreaterThanOrEqual(0);
    expect(after.quantity + (shipped._sum.quantity ?? 0)).toBe(100);
  });

  it("REGISTER_RETURN duplicates create one return load; competing returns never exceed what shipped", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const d = await draft(code, 60);
    await confirm(d, 60, fx.users.wh);
    const req = { clientActionId: id(), shipmentItemId: d.itemId, quantity: 20, reason: "RMA" };
    await duplicates(() => registerReturnUseCase(deps, fx.users.qa, req));
    expect(await db.customerReturn.count()).toBe(1);

    const ret = (quantity: number) => () =>
      registerReturnUseCase(deps, fx.users.qa, {
        clientActionId: id(),
        shipmentItemId: d.itemId,
        quantity,
        reason: "RMA",
      });
    await compete([ret(30), ret(30)]); // only 40 left to return
    const returned = await db.customerReturn.aggregate({ _sum: { quantity: true } });
    expect(returned._sum.quantity).toBeLessThanOrEqual(60);
  });
});

describe("INVENTORY_CAPTURE", () => {
  it("the same capture sent at once is counted once", async () => {
    const code = await create(100);
    await toWarehouse(code);
    const loc = await upsertLocation(deps, fx.users.admin, {
      code: "AD20",
      name: "ALMACÉN FG",
      inventoryStates: ["WAREHOUSE"],
    });
    const { campaignId } = await createCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      name: "Concurrencia",
    });
    const { campaignLocationId } = await addCampaignLocation(deps, fx.users.admin, {
      campaignId,
      locationId: loc.id,
    });
    await assignUser(deps, fx.users.admin, {
      campaignLocationId,
      userId: fx.users.wh.userId,
      function: "COUNTER",
    });
    await advanceCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      campaignId,
      to: "COUNTING",
    });
    const req = { clientActionId: id(), campaignLocationId, code, countedQty: 98 };
    await duplicates(() => captureCount(deps, fx.users.wh, req));
    expect(await db.inventoryCount.count()).toBe(1);
  });
});
