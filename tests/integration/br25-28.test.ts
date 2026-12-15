import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { registerReturnUseCase } from "@/application/returns";
import {
  addShipmentItemUseCase,
  confirmShipmentUseCase,
  createShipmentUseCase,
} from "@/application/shipments";
import { getTicketInfo, recordBrowserPrint } from "@/application/tickets";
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
async function create(qty = 100) {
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
async function rejects(p: Promise<unknown>, code: string) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
}
async function toWarehouse(code: string) {
  const { cc, qa, fork, wh } = fx.users;
  for (let i = 0; i < 3; i++) {
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fork, code, { type: "MOVE" });
  }
  await exec(cc, code, { type: "CONFIRM_CYCLE" });
  await exec(qa, code, { type: "SEAL_QUALITY" });
  await exec(fork, code, { type: "MOVE" });
  await enterWarehouse(db, wh, code);
}
async function shippedReturn() {
  const code = await create(100);
  await toWarehouse(code);
  const s = await createShipmentUseCase(deps, fx.users.wh, { clientActionId: id() });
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
  const r = await registerReturnUseCase(deps, fx.users.qa, {
    clientActionId: id(),
    shipmentItemId: item.itemId,
    quantity: 30,
    reason: "RMA",
  });
  return { original: code, ret: r.returnLoadCode };
}

describe("BR-27 printing and reprinting", () => {
  it("PRINT then REPRINT (reason required) are audited with load, user, time and reason; no new load", async () => {
    const code = await create();
    const loadsBefore = await db.load.count();
    await recordBrowserPrint(deps, fx.users.cc, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
    });
    await rejects(
      recordBrowserPrint(deps, fx.users.admin, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: await version(code),
      }),
      "INVALID_INPUT",
    );
    await recordBrowserPrint(deps, fx.users.admin, {
      clientActionId: id(),
      loadCode: code,
      expectedVersion: await version(code),
      reason: "Ticket ilegible",
    });
    expect(await db.load.count()).toBe(loadsBefore);
    const audits = await db.auditLog.findMany({
      where: { action: { in: ["TICKET_PRINT", "TICKET_REPRINT"] } },
      orderBy: { id: "asc" },
    });
    expect(audits.map((a) => [a.action, a.actorId])).toEqual([
      ["TICKET_PRINT", fx.users.cc.userId],
      ["TICKET_REPRINT", fx.users.admin.userId],
    ]);
    expect(audits[1].metadata).toMatchObject({
      code,
      print: { reprint: true, reason: "Ticket ilegible" },
    });
    expect(audits[1].createdAt).toBeInstanceOf(Date);
  });

  it("WAREHOUSE prints returns and warehouse material, not production loads; RCV/QUALITY/FORKLIFT never", async () => {
    const prod = await create();
    await rejects(getTicketInfo(db, prod, fx.users.wh), "FORBIDDEN");
    const { ret } = await shippedReturn();
    expect((await getTicketInfo(db, ret, fx.users.wh))?.loadCode).toBe(ret);
    for (const who of [fx.users.qa, fx.users.fork, fx.users.rcv]) {
      await rejects(getTicketInfo(db, prod, who), "FORBIDDEN");
    }
  });
});

describe("BR-28 return rework and BR-26 warehouse gate", () => {
  it("disposition REWORK reworks the RETURN load (original untouched), then pre-warehouse → warehouse", async () => {
    const { original, ret } = await shippedReturn();
    const origBefore = await db.load.findUniqueOrThrow({
      where: { code: original },
      include: { steps: true },
    });
    await exec(fx.users.qa, ret, {
      type: "DISPOSITION_RETURN",
      resolution: "REWORK",
      note: "Reprocesar desde 900",
      returnToPosition: 4,
    });

    const load = await db.load.findUniqueOrThrow({
      where: { code: ret },
      include: { steps: true, reworks: true, holds: true, returnedAs: true },
    });
    expect(load).toMatchObject({ qualityState: "REWORK", inventoryState: "PRODUCTION" });
    expect(load.steps.map((s) => [s.processCodeSnapshot, s.kind])).toEqual([["900", "REWORK"]]);
    expect(load.reworks[0]).toMatchObject({ status: "IN_PROGRESS", quantity: 30 });
    expect(load.holds[0]).toMatchObject({ releaseResolution: "RETURN_REWORK" });
    expect(load.returnedAs).toMatchObject({
      resolution: "REWORK",
      resolvedById: fx.users.qa.userId,
    });
    const origAfter = await db.load.findUniqueOrThrow({
      where: { code: original },
      include: { steps: true },
    });
    expect(origAfter).toMatchObject({
      workflowState: "CLOSED",
      inventoryState: "OUT",
      version: origBefore.version,
    });
    expect(origAfter.steps).toEqual(origBefore.steps);

    await exec(fx.users.cc, ret, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.qa, ret, { type: "SEAL_QUALITY" });
    await exec(fx.users.fork, ret, { type: "MOVE" });
    expect(await db.load.findUniqueOrThrow({ where: { code: ret } })).toMatchObject({
      qualityState: "OK",
      inventoryState: "PRE_WAREHOUSE",
    });
    // BR-44: no digital RCV — the warehouse enters it directly.
    await enterWarehouse(db, fx.users.wh, ret);
    expect(await db.load.findUniqueOrThrow({ where: { code: ret } })).toMatchObject({
      inventoryState: "WAREHOUSE",
    });
  });

  it("the return HOLD cannot be released outside the disposition", async () => {
    const { ret } = await shippedReturn();
    const hold = await db.hold.findFirstOrThrow({ where: { load: { code: ret } } });
    await rejects(
      exec(fx.users.qa, ret, { type: "RELEASE_HOLD", holdId: hold.id, comment: "ok" }),
      "INVALID_STATE",
    );
    await rejects(
      exec(fx.users.admin, ret, {
        type: "RESOLVE_HOLD_TO_SCRAP",
        holdId: hold.id,
        quantity: 30,
        reason: "x",
      }),
      "INVALID_STATE",
    );
    expect((await db.customerReturn.findFirstOrThrow()).resolution).toBe("PENDING");
  });
});
