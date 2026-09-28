import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { publishProductRoute } from "@/application/product-routes";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

async function create(quantity = 150) {
  return createLoadUseCase(deps, fx.users.cc, {
    clientActionId: id(),
    partNumber: fx.partNumber,
    shopOrderNumber: "SO-5001",
    quantity,
  });
}

/** Runs a command as if the operator just loaded a fresh screen (unless a version is given). */
async function exec(
  who: Actor,
  loadCode: string,
  command: LoadCommand,
  extra: { clientActionId?: string; expectedVersion?: number } = {},
) {
  const expectedVersion =
    extra.expectedVersion ??
    (await db.load.findUnique({ where: { code: loadCode } }))?.version ??
    1;
  return executeLoadCommand(deps, who, {
    clientActionId: extra.clientActionId ?? id(),
    loadCode,
    command,
    expectedVersion,
  });
}

async function expectDomainError(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e) => e,
  );
  expect(err).toBeInstanceOf(DomainError);
  expect((err as DomainError).code).toBe(code);
}

describe("main flow end-to-end", () => {
  it("create → CC/move ×3 → routing_seq 900 CC+Quality → pre-warehouse → warehouse", async () => {
    const { code } = await create();
    expect(code).toBe("LOAD-000001");
    const { cc, qa, fork, wh } = fx.users;

    for (let i = 0; i < 3; i++) {
      await exec(cc, code, { type: "CONFIRM_CYCLE" });
      await exec(fork, code, { type: "MOVE" });
    }
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await expectDomainError(exec(fork, code, { type: "MOVE" }), "SEAL_MISSING");
    await exec(qa, code, { type: "SEAL_QUALITY" });
    await exec(fork, code, { type: "MOVE" });
    await exec(wh, code, { type: "ENTER_WAREHOUSE" }); // BR-44: no digital RCV

    const load = await db.load.findUniqueOrThrow({
      where: { code },
      include: { steps: true, seals: true },
    });
    expect(load.inventoryState).toBe("WAREHOUSE");
    expect(load.workflowState).toBe("ROUTE_COMPLETED");
    expect(load.steps.every((s) => s.status === "COMPLETED")).toBe(true);
    expect(load.seals.filter((s) => s.type === "CYCLE")).toHaveLength(4);
    expect(load.seals.filter((s) => s.type === "QUALITY")).toHaveLength(1);

    const events = await db.loadEvent.findMany({
      where: { loadId: load.id },
      orderBy: { id: "asc" },
    });
    expect(events.map((e) => e.type)).toEqual([
      "LOAD_CREATED",
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PROCESS_MOVED",
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PROCESS_MOVED",
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PROCESS_MOVED",
      "CYCLE_SEALED",
      "QUALITY_SEALED",
      "PROCESS_COMPLETED",
      "PRE_WAREHOUSE_ENTERED",
      "WAREHOUSE_ENTERED",
    ]);
    // version increments exactly once per successful command (1 create + 10 commands)
    expect(load.version).toBe(11);
    expect(await db.auditLog.count({ where: { entityId: load.id } })).toBe(11);
    // The role at the moment of each action is kept (BR-37).
    expect(new Set(events.map((e) => e.actorRole))).toEqual(
      new Set(["CYCLE_COUNTER", "FORKLIFT", "QUALITY", "WAREHOUSE"]),
    );
  });

  it("quantity decrease is recorded with before/after/delta and step", async () => {
    const { code } = await create(150);
    await exec(fx.users.cc, code, { type: "CHANGE_QUANTITY", newQuantity: 142, reason: "rebaba" });
    const ev = await db.loadEvent.findFirstOrThrow({ where: { type: "QUANTITY_ADJUSTED" } });
    expect(ev.payload).toMatchObject({
      from: 150,
      to: 142,
      delta: -8,
      processCode: "100",
      cause: "DECREASE_BY_CC",
    });
    expect((await db.load.findUniqueOrThrow({ where: { code } })).quantity).toBe(142);
  });

  it("increase request blocks the load and is persisted as a pending discrepancy", async () => {
    const { code } = await create(150);
    await exec(fx.users.cc, code, {
      type: "CHANGE_QUANTITY",
      newQuantity: 155,
      reason: "sobrante",
    });
    const d = await db.quantityDiscrepancy.findFirstOrThrow();
    expect(d).toMatchObject({ status: "PENDING", previousQty: 150, proposedQty: 155 });
    expect((await db.load.findUniqueOrThrow({ where: { code } })).quantity).toBe(150);
    await expectDomainError(exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }), "LOAD_BLOCKED");
  });

  it("hold is persisted with reason, user and location, and released once", async () => {
    const { code } = await create();
    await exec(fx.users.cc, code, { type: "PLACE_HOLD", reason: "Porosidad", comment: "zona B" });
    await expectDomainError(exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }), "LOAD_ON_HOLD");
    const hold = await db.hold.findFirstOrThrow();
    expect(hold).toMatchObject({
      reason: "Porosidad",
      locationSnapshot: "100 Inyección",
      createdById: fx.users.cc.userId,
    });
    await exec(fx.users.qa, code, {
      type: "RELEASE_HOLD",
      holdId: hold.id,
      comment: "OK tras revisión",
    });
    const released = await db.hold.findFirstOrThrow();
    expect(released.releasedById).toBe(fx.users.qa.userId);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).qualityState).toBe("OK");
  });

  it("unknown load gives an operator message", async () => {
    await expectDomainError(
      exec(fx.users.cc, "LOAD-999999", { type: "CONFIRM_CYCLE" }),
      "NOT_FOUND",
    );
  });
});

describe("idempotency (client_action_id)", () => {
  it("same action sent twice does not duplicate events", async () => {
    const { code } = await create();
    const clientActionId = id();
    // a retry resends exactly the same request, including the version the screen showed
    const first = await exec(
      fx.users.cc,
      code,
      { type: "CONFIRM_CYCLE" },
      { clientActionId, expectedVersion: 1 },
    );
    const second = await exec(
      fx.users.cc,
      code,
      { type: "CONFIRM_CYCLE" },
      { clientActionId, expectedVersion: 1 },
    );
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.version).toBe(first.version);
    expect(await db.seal.count()).toBe(1);
    expect(await db.loadEvent.count({ where: { type: "CYCLE_SEALED" } })).toBe(1);
  });

  it("concurrent duplicates (double tap on slow network) execute once", async () => {
    const { code } = await create();
    const clientActionId = id();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { clientActionId, expectedVersion: 1 }),
      ),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await db.seal.count()).toBe(1);
  });

  it("create load twice with the same id creates one load", async () => {
    const req = {
      clientActionId: id(),
      partNumber: fx.partNumber,
      shopOrderNumber: "SO-1",
      quantity: 10,
    };
    const a = await createLoadUseCase(deps, fx.users.cc, req);
    const b = await createLoadUseCase(deps, fx.users.cc, req);
    expect(b).toMatchObject({ code: a.code, replayed: true });
    expect(await db.load.count()).toBe(1);
  });

  it("reusing an id with a different payload is rejected", async () => {
    const { code } = await create();
    const clientActionId = id();
    await exec(fx.users.cc, code, { type: "PLACE_HOLD", reason: "A" }, { clientActionId });
    await expectDomainError(
      exec(fx.users.cc, code, { type: "PLACE_HOLD", reason: "B" }, { clientActionId }),
      "DUPLICATE_ACTION_CONFLICT",
    );
  });

  it("a failed command does not consume the id; retry after fixing works", async () => {
    const { code } = await create();
    const clientActionId = id();
    await expectDomainError(
      exec(fx.users.fork, code, { type: "MOVE" }, { clientActionId }),
      "SEAL_MISSING",
    );
    expect(await db.clientAction.count({ where: { id: clientActionId } })).toBe(0);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const retry = await exec(fx.users.fork, code, { type: "MOVE" }, { clientActionId });
    expect(retry.replayed).toBe(false);
  });
});

describe("concurrency", () => {
  it("two Cycle Counters confirming at the same time → exactly one seal", async () => {
    const { code } = await create();
    const results = await Promise.allSettled([
      exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { expectedVersion: 1 }),
      exec(fx.users.cc2, code, { type: "CONFIRM_CYCLE" }, { expectedVersion: 1 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as DomainError).code).toBe("STALE_STATE");
    expect(await db.seal.count()).toBe(1);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).version).toBe(2);
  });

  it("operators acting on the same screen: exactly one wins, the rest must refresh", async () => {
    const { code } = await create();
    const { cc, cc2, qa, fork } = fx.users;
    const v1 = { expectedVersion: 1 };
    const results = await Promise.allSettled([
      exec(cc, code, { type: "CONFIRM_CYCLE" }, v1),
      exec(cc2, code, { type: "CONFIRM_CYCLE" }, v1),
      exec(fork, code, { type: "MOVE" }, v1),
      exec(qa, code, { type: "PLACE_HOLD", reason: "revisión" }, v1),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBeLessThanOrEqual(1); // MOVE can never succeed at v1 (no seal yet)
    for (const r of results) {
      if (r.status === "rejected") {
        expect(["STALE_STATE", "SEAL_MISSING"]).toContain((r.reason as DomainError).code);
      }
    }
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    expect(load.version).toBe(1 + ok.length);
    expect(
      await db.loadEvent.count({ where: { loadId: load.id, loadVersion: { gt: 1 } } }),
    ).toBeLessThanOrEqual(2);
    expect(await db.seal.count({ where: { routeStep: { position: { gt: 1 } } } })).toBe(0);
  });

  it("without a stale check, a late confirmation would seal the next step: required version prevents it", async () => {
    const { code } = await create();
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { expectedVersion: 1 });
    await exec(fx.users.fork, code, { type: "MOVE" }, { expectedVersion: 2 });
    // cc2 still has the version-1 screen of step 100 open
    await expectDomainError(
      exec(fx.users.cc2, code, { type: "CONFIRM_CYCLE" }, { expectedVersion: 1 }),
      "STALE_STATE",
    );
    expect(await db.seal.count()).toBe(1);
  });

  it("missing expectedVersion is rejected as invalid input", async () => {
    const { code } = await create();
    await expectDomainError(
      executeLoadCommand(deps, fx.users.cc, {
        clientActionId: id(),
        loadCode: code,
        command: { type: "CONFIRM_CYCLE" },
      }),
      "INVALID_INPUT",
    );
  });

  it("acting on a stale screen (expectedVersion) is rejected", async () => {
    const { code } = await create();
    await exec(fx.users.qa, code, { type: "PLACE_HOLD", reason: "x" }); // version 1 → 2
    await expectDomainError(
      exec(fx.users.cc, code, { type: "CANCEL_VALIDATION", reason: "y" }, { expectedVersion: 1 }),
      "STALE_STATE",
    );
  });
});

describe("frozen routes", () => {
  it("changing a product route does not alter existing loads", async () => {
    const old = await create();
    await publishProductRoute(deps, fx.users.admin, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      processCodes: ["100", "300"],
    });
    const fresh = await create();

    const steps = async (code: string) =>
      (
        await db.load.findUniqueOrThrow({
          where: { code },
          include: { steps: { orderBy: { position: "asc" } } },
        })
      ).steps.map((s) => s.processCodeSnapshot);
    expect(await steps(old.code)).toEqual(["100", "200", "300", "900"]);
    expect(await steps(fresh.code)).toEqual(["100", "300"]);

    // renaming a process later does not rewrite the frozen snapshot either
    await db.process.update({ where: { code: "200" }, data: { name: "RENOMBRADO" } });
    const s2 = await db.loadRouteStep.findFirstOrThrow({
      where: { load: { code: old.code }, position: 2 },
    });
    expect(s2.processNameSnapshot).toBe("Granallado");
  });

  it("only ADMIN publishes routes", async () => {
    await expect(
      publishProductRoute(deps, fx.users.cc, {
        clientActionId: id(),
        partNumber: fx.partNumber,
        processCodes: ["100"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("business rules decided 2026-09-25", () => {
  it("BR-17: ADMIN approves an increase; persisted with discrepancy resolution", async () => {
    const { code } = await create(150);
    await exec(fx.users.cc, code, {
      type: "CHANGE_QUANTITY",
      newQuantity: 158,
      reason: "sobrante",
    });
    const d = await db.quantityDiscrepancy.findFirstOrThrow();
    await expectDomainError(
      exec(fx.users.qa, code, {
        type: "RESOLVE_INCREASE",
        discrepancyId: d.id,
        approve: true,
        note: "x",
      }),
      "FORBIDDEN",
    );
    await exec(fx.users.admin, code, {
      type: "RESOLVE_INCREASE",
      discrepancyId: d.id,
      approve: true,
      note: "verificado físicamente",
    });
    expect((await db.load.findUniqueOrThrow({ where: { code } })).quantity).toBe(158);
    expect(await db.quantityDiscrepancy.findFirstOrThrow()).toMatchObject({
      status: "APPROVED",
      resolvedById: fx.users.admin.userId,
    });
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
  });

  it("BR-44: the legacy RCV role cannot act; a Quality HOLD in pre-warehouse blocks entry", async () => {
    const { code } = await create();
    const { cc, qa, fork, rcv, wh } = fx.users;
    for (let i = 0; i < 3; i++) {
      await exec(cc, code, { type: "CONFIRM_CYCLE" });
      await exec(fork, code, { type: "MOVE" });
    }
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await exec(qa, code, { type: "SEAL_QUALITY" });
    await exec(fork, code, { type: "MOVE" });
    await expectDomainError(exec(rcv, code, { type: "ENTER_WAREHOUSE" }), "FORBIDDEN");
    await expectDomainError(
      executeLoadCommand({ db }, rcv, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: (await db.load.findUniqueOrThrow({ where: { code } })).version,
        command: { type: "APPROVE_RCV" } as unknown as LoadCommand, // removed command
      }),
      "INVALID_INPUT",
    );
    await exec(qa, code, { type: "PLACE_HOLD", reason: "Etiqueta ilegible" });
    await expectDomainError(exec(wh, code, { type: "ENTER_WAREHOUSE" }), "LOAD_ON_HOLD");
    expect(await db.rcvReview.count()).toBe(0);
  });

  it("BR-23: quantity 0 leaves a DEPLETED load that is kept, with full history", async () => {
    const { code } = await create(20);
    await exec(fx.users.cc, code, {
      type: "CHANGE_QUANTITY",
      newQuantity: 0,
      reason: "fundición fallida",
    });
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    expect(load).toMatchObject({ quantity: 0, workflowState: "DEPLETED" });
    const types = (
      await db.loadEvent.findMany({ where: { loadId: load.id }, orderBy: { id: "asc" } })
    ).map((e) => e.type);
    expect(types).toEqual(["LOAD_CREATED", "QUANTITY_ADJUSTED", "LOAD_DEPLETED"]);
    await expectDomainError(exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }), "LOAD_CLOSED");
  });

  it("BR-23: the database refuses a zero-quantity load that is not terminal", async () => {
    await create(20);
    await expect(db.$executeRawUnsafe(`UPDATE load SET quantity = 0`)).rejects.toThrow(
      /load_zero_is_terminal/,
    );
  });

  it("BR-10: the same shop order can hold loads of different PNs; it is recorded, not overwritten", async () => {
    const a = await create();
    const b = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: "PN-2002",
      shopOrderNumber: "SO-5001",
      quantity: 30,
    });
    const loads = await db.load.findMany({
      include: { product: true, shopOrder: true },
      orderBy: { code: "asc" },
    });
    expect(loads.map((l) => [l.code, l.product.partNumber, l.shopOrder.number])).toEqual([
      [a.code, "PN-1001", "SO-5001"],
      [b.code, "PN-2002", "SO-5001"],
    ]);
    const ev = await db.loadEvent.findFirstOrThrow({ where: { type: "SHOP_ORDER_PN_DIFFERS" } });
    expect(ev.loadId).toBe(b.loadId);
    expect(ev.payload).toEqual({
      shopOrderNumber: "SO-5001",
      partNumber: "PN-2002",
      otherPartNumbers: ["PN-1001"],
    });
  });
});

describe("BR-22: forklift moves are fully recorded", () => {
  it("stores load, origin, destination, user and timestamp", async () => {
    const { code, loadId } = await create();
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const before = new Date();
    await exec(fx.users.fork, code, { type: "MOVE" });
    const ev = await db.loadEvent.findFirstOrThrow({ where: { type: "PROCESS_MOVED" } });
    expect(ev.loadId).toBe(loadId);
    expect(ev.actorId).toBe(fx.users.fork.userId);
    expect(ev.occurredAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(ev.payload).toMatchObject({ from: "100 Inyección", to: "200 Granallado" });
  });
});

describe("frozen routes keep step order, routing_seq and step Quality (BR-05, BR-45)", () => {
  it("a load created with V1 keeps V1; new loads use V2; Quality follows each load's own steps", async () => {
    const a = (await create()).code; // V1: 100 → 200 → 300 → 900 (Quality at routing_seq 900)
    await publishProductRoute(deps, fx.users.admin, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      steps: [
        { processCode: "100", routingSeq: 100 },
        { processCode: "300", routingSeq: 300, requiresQualitySeal: true },
        { processCode: "900", routingSeq: 900, requiresQualitySeal: false },
        { processCode: "900", routingSeq: 900 }, // duplicated source row: preserved (B4)
      ],
    });
    const b = (await create()).code;
    const frozen = async (code: string) =>
      (
        await db.loadRouteStep.findMany({
          where: { load: { code } },
          orderBy: { position: "asc" },
        })
      ).map((s) => [
        s.position,
        s.processCodeSnapshot,
        s.routingSeqSnapshot,
        s.requiresQualitySeal,
      ]);
    expect(await frozen(a)).toEqual([
      [1, "100", 100, false],
      [2, "200", 200, false],
      [3, "300", 300, false],
      [4, "900", 900, true],
    ]);
    expect(await frozen(b)).toEqual([
      [1, "100", 100, false],
      [2, "300", 300, true],
      [3, "900", 900, false],
      [4, "900", 900, true],
    ]);
    // B needs Quality at its step 2 (300); A does not.
    await exec(fx.users.cc, b, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.fork, b, { type: "MOVE" });
    await exec(fx.users.cc, b, { type: "CONFIRM_CYCLE" });
    await expectDomainError(exec(fx.users.fork, b, { type: "MOVE" }), "SEAL_MISSING");
    await exec(fx.users.qa, b, { type: "SEAL_QUALITY" });
    await exec(fx.users.fork, b, { type: "MOVE" });
    for (let i = 0; i < 2; i++) {
      await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" });
      await exec(fx.users.fork, a, { type: "MOVE" });
    }
    await exec(fx.users.cc, a, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.fork, a, { type: "MOVE" }); // 300 needs no Quality in V1
    const created = await db.loadEvent.findFirstOrThrow({
      where: { load: { code: a }, type: "LOAD_CREATED" },
    });
    expect(
      (created.payload as { route: { routingSeq: number }[] }).route.map((r) => r.routingSeq),
    ).toEqual([100, 200, 300, 900]);
  });

  it("rejects routes above the technical limit of 50 steps, accepts 23", async () => {
    const steps = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        processCode: i % 2 ? "200" : "100",
        routingSeq: 100 + i,
      }));
    await publishProductRoute(deps, fx.users.admin, {
      clientActionId: id(),
      partNumber: fx.partNumber,
      steps: steps(23),
    });
    expect(await db.loadRouteStep.count({ where: { load: { code: (await create()).code } } })).toBe(
      23,
    );
    await expect(
      publishProductRoute(deps, fx.users.admin, {
        clientActionId: id(),
        partNumber: fx.partNumber,
        steps: steps(51),
      }),
    ).rejects.toThrow();
  });
});
