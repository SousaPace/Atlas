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

function exec(
  who: Actor,
  loadCode: string,
  command: LoadCommand,
  extra: { clientActionId?: string; expectedVersion?: number } = {},
) {
  return executeLoadCommand(deps, who, {
    clientActionId: extra.clientActionId ?? id(),
    loadCode,
    command,
    expectedVersion: extra.expectedVersion,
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
  it("create → CC/move ×3 → 900 CC+Quality → pre-warehouse → RCV → warehouse", async () => {
    const { code } = await create();
    expect(code).toBe("LOAD-000001");
    const { cc, qa, fork, rcv, wh } = fx.users;

    for (let i = 0; i < 3; i++) {
      await exec(cc, code, { type: "CONFIRM_CYCLE" });
      await exec(fork, code, { type: "MOVE" });
    }
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await expectDomainError(exec(fork, code, { type: "MOVE" }), "SEAL_MISSING");
    await exec(qa, code, { type: "SEAL_QUALITY" });
    await exec(fork, code, { type: "MOVE" });
    await expectDomainError(exec(wh, code, { type: "ENTER_WAREHOUSE" }), "RCV_MISSING");
    await exec(rcv, code, { type: "APPROVE_RCV" });
    await exec(wh, code, { type: "ENTER_WAREHOUSE" });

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
      "RCV_APPROVED",
      "WAREHOUSE_ENTERED",
    ]);
    // version increments exactly once per successful command (1 create + 11 commands)
    expect(load.version).toBe(12);
    expect(await db.auditLog.count({ where: { entityId: load.id } })).toBe(12);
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
    const first = await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { clientActionId });
    const second = await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { clientActionId });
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
        exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }, { clientActionId }),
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
      exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" }),
      exec(fx.users.cc2, code, { type: "CONFIRM_CYCLE" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((rejected.reason as DomainError).code).toBe("SEAL_DUPLICATE");
    expect(await db.seal.count()).toBe(1);
    expect((await db.load.findUniqueOrThrow({ where: { code } })).version).toBe(2);
  });

  it("many mixed concurrent operations leave a consistent state", async () => {
    const { code } = await create();
    const { cc, cc2, qa, fork } = fx.users;
    await Promise.allSettled([
      exec(cc, code, { type: "CONFIRM_CYCLE" }),
      exec(cc2, code, { type: "CONFIRM_CYCLE" }),
      exec(fork, code, { type: "MOVE" }),
      exec(fork, code, { type: "MOVE" }),
      exec(qa, code, { type: "PLACE_HOLD", reason: "revisión" }),
    ]);
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    const events = await db.loadEvent.findMany({ where: { loadId: load.id } });
    // one version per successful command; events never share a version with another command
    const versions = new Set(events.map((e) => e.loadVersion));
    expect(Math.max(...versions)).toBe(load.version);
    // only step 100 can be sealed, and at most once (a hold may have won the race first)
    expect(await db.seal.count()).toBeLessThanOrEqual(1);
    expect(await db.seal.count({ where: { routeStep: { position: { gt: 1 } } } })).toBe(0);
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
