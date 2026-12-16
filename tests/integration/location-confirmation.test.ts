import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { relocateLoadUseCase } from "@/application/load-relocate";
import { getDashboard } from "@/application/queries/admin";
import { getLoadView } from "@/application/queries/load-view";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { hashPassword } from "@/infrastructure/auth/password";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

/**
 * BR-55 (2026-12-16): no Quality; the Cycle Counter confirms where the load is before counting
 * ("¿confirmas que la carga se encuentra aquí?"), reports it when it is not there, and only an
 * admin (with password) relocates it, filling the steps it skipped.
 */
const db = testDb();
const deps = { db };
let fx: Fixture;
const PASSWORD = "clave-admin-123";

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  await db.user.update({
    where: { id: fx.users.admin.userId },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
});
afterAll(() => db.$disconnect());

async function create(quantity = 150) {
  return (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: fx.partNumber, // 100 → 200 → 300 → 900
      shopOrderNumber: "SO-5501",
      quantity,
    })
  ).code;
}
async function exec(who: Actor, code: string, command: LoadCommand) {
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    command,
  });
}
async function errorOf(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  return e as DomainError;
}
const steps = (code: string) =>
  db.loadRouteStep.findMany({
    where: { load: { code } },
    orderBy: { position: "asc" },
    include: { seals: true },
  });
async function relocate(code: string, targetPosition: number | null, password = PASSWORD) {
  const { version } = await db.load.findUniqueOrThrow({ where: { code } });
  return relocateLoadUseCase(deps, fx.users.admin, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: version,
    targetPosition,
    note: "La encontraron en la CNC",
    password,
  });
}

describe("BR-55 location confirmation before counting", () => {
  it("creating confirms step 1; confirming at the next step records the move by the CC", async () => {
    const code = await create();
    expect((await steps(code))[0].locationConfirmedAt).toBeInstanceOf(Date);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    const view = (await getLoadView(db, code, fx.users.cc))!;
    expect(view.requirement).toEqual({
      kind: "CONFIRM_LOCATION",
      step: "200 Granallado",
      moves: true,
    });
    expect(view.available).toEqual(
      expect.arrayContaining(["CONFIRM_LOCATION", "REPORT_MISPLACED"]),
    );
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
    const s = await steps(code);
    expect(s[1]).toMatchObject({ status: "IN_PROCESS" });
    expect(s[1].locationConfirmedAt).toBeInstanceOf(Date);
    const moved = await db.loadEvent.findFirstOrThrow({ where: { type: "PROCESS_MOVED" } });
    expect(moved).toMatchObject({ actorId: fx.users.cc.userId, actorRole: "CYCLE_COUNTER" });
  });

  it("'no está aquí': stored, blocks counting and shows on the admin dashboard; dismissal clears it", async () => {
    const code = await create();
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, {
      type: "REPORT_MISPLACED",
      reportedPosition: 3,
      note: "Está junto a la CNC",
    });
    const report = await db.misplacementReport.findFirstOrThrow();
    expect(report).toMatchObject({
      expectedLabel: "200 Granallado",
      reportedLabel: "300 Maquinado",
      note: "Está junto a la CNC",
      reportedById: fx.users.cc.userId,
      resolvedAt: null,
    });
    expect((await errorOf(exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" }))).code).toBe(
      "LOAD_MISPLACED",
    );
    const dash = await getDashboard(db);
    expect(dash.misplaced).toEqual([
      expect.objectContaining({
        code,
        expected: "200 Granallado",
        reported: "300 Maquinado",
      }),
    ]);
    // Only administration resolves it.
    expect(
      (await errorOf(exec(fx.users.cc, code, { type: "DISMISS_MISPLACED", note: "x" }))).code,
    ).toBe("FORBIDDEN");
    await exec(fx.users.admin, code, { type: "DISMISS_MISPLACED", note: "Ya la regresaron" });
    expect(await db.misplacementReport.findFirstOrThrow()).toMatchObject({
      resolution: "DISMISSED",
      resolvedById: fx.users.admin.userId,
      resolutionNote: "Ya la regresaron",
    });
    expect((await getDashboard(db)).misplaced).toEqual([]);
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" }); // the CC can confirm again
  });

  it("an admin relocation needs the password, fills the skipped steps and resolves the report", async () => {
    const code = await create();
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "REPORT_MISPLACED", reportedPosition: 4 });

    const wrong = await errorOf(relocate(code, 4, "otra-clave"));
    expect(wrong.code).toBe("FORBIDDEN");
    expect((await steps(code)).map((s) => s.status)).toEqual([
      "COMPLETED",
      "PENDING",
      "PENDING",
      "PENDING",
    ]);
    await expect(
      relocateLoadUseCase(deps, fx.users.cc, {
        clientActionId: id(),
        loadCode: code,
        expectedVersion: 1,
        targetPosition: 4,
        note: "x",
        password: "x",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const r = await relocate(code, 4);
    expect(r.events).toEqual(["STEP_FILLED_BY_ADMIN", "STEP_FILLED_BY_ADMIN", "LOAD_RELOCATED"]);
    const s = await steps(code);
    expect(s.map((x) => x.status)).toEqual(["COMPLETED", "COMPLETED", "COMPLETED", "IN_PROCESS"]);
    expect(s[1].seals).toMatchObject([
      { type: "CYCLE", userId: fx.users.admin.userId, quantity: 150 },
    ]);
    expect(s[1].arrivedAt).toBeNull(); // filled, never reached: no process time
    expect(s[3].locationConfirmedAt).toBeInstanceOf(Date);
    expect(await db.misplacementReport.findFirstOrThrow()).toMatchObject({
      resolution: "RELOCATED",
      resolvedById: fx.users.admin.userId,
    });
    const view = (await getLoadView(db, code, fx.users.cc))!;
    expect(view.requirement).toEqual({ kind: "CYCLE_SEAL", step: "900 Inspección final" });
    // The last count sends it to its warehouse entry.
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    expect((await db.load.findUniqueOrThrow({ where: { code } })).inventoryState).toBe(
      "PRE_WAREHOUSE",
    );
  });

  it("an admin can place a load at the end of its route (it then waits for its warehouse entry)", async () => {
    const code = await create();
    await relocate(code, null);
    const load = await db.load.findUniqueOrThrow({ where: { code } });
    expect(load).toMatchObject({ inventoryState: "PRE_WAREHOUSE", currentStepId: null });
    expect((await steps(code)).every((s) => s.status === "COMPLETED")).toBe(true);
    expect((await errorOf(relocate(code, 2))).code).toBe("INVALID_STATE");
  });
});
