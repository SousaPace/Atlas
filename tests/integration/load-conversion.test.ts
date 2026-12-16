import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import { executeLoadCommand } from "@/application/load-commands";
import { convertToVariantsUseCase } from "@/application/load-conversion";
import { publishProductRoute } from "@/application/product-routes";
import { getLoadView } from "@/application/queries/load-view";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, initialPrice, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;
const BASE = "201-00724-001";

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  // Real-catalog shape: CNC department 101, system-generated inventory, sand/file, ship.
  await db.process.createMany({
    data: [
      { code: "42MC136", name: "CNC OKUMA500 HMC#136", department: 101 },
      { code: "42MC140", name: "CNC OKUMA500 HMC#140", department: 101 },
      { code: "42OT999", name: "System Generated Inventory", department: 120 },
      { code: "42SF000", name: "SAND/FILE", department: 120 },
      { code: "42SH000", name: "SHIP (FINISH)", department: 200 },
    ],
  });
  const route = async (pn: string, steps: [string, number][]) => {
    await db.product.create({ data: { partNumber: pn, prices: initialPrice("10") } });
    await publishProductRoute({ db }, fx.users.admin, {
      clientActionId: randomUUID(),
      partNumber: pn,
      steps: steps.map(([processCode, routingSeq]) => ({ processCode, routingSeq })),
    });
  };
  await route(BASE, [
    ["100", 75],
    ["42SF000", 300],
    ["42MC136", 350],
    ["42SH000", 900],
  ]);
  await route(`${BASE}-M1`, [
    ["42OT999", 299],
    ["42MC140", 300],
    ["42SH000", 900],
  ]);
  await route(`${BASE}-M2`, [
    ["42OT999", 299],
    ["42MC140", 325],
    ["42SF000", 330],
    ["42SH000", 900],
  ]);
  await route(`${BASE}-M7`, [
    ["42OT999", 299],
    ["42MC136", 325],
    ["42SH000", 900],
  ]);
});
afterAll(() => db.$disconnect());

async function version(code: string) {
  return (await db.load.findUniqueOrThrow({ where: { code } })).version;
}
async function exec(who: Actor, code: string, command: LoadCommand) {
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    command,
    expectedVersion: await version(code),
  });
}
/** A base load of 300 waiting for CC validation at its machining step (42MC136). */
async function baseAtMachining(quantity = 300) {
  const { code } = await createLoadUseCase(deps, fx.users.cc, {
    clientActionId: id(),
    partNumber: BASE,
    shopOrderNumber: "4240456/1",
    quantity,
  });
  for (let i = 0; i < 2; i++) {
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
  }
  return code;
}
async function convert(code: string, outputs: [string, number][], who: Actor = fx.users.cc) {
  return convertToVariantsUseCase(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: await version(code),
    outputs: outputs.map(([partNumber, quantity]) => ({ partNumber, quantity })),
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

describe("BR-46 conversion to -M# variants at machining", () => {
  it("the load screen offers the variants only at the machining step, to Cycle Counter", async () => {
    const code = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: BASE,
      shopOrderNumber: "4240456/1",
      quantity: 300,
    }).then((r) => r.code);
    expect((await getLoadView(db, code, fx.users.cc))!.conversionOptions).toEqual([]);
    for (let i = 0; i < 2; i++) {
      await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
      await exec(fx.users.cc, code, { type: "CONFIRM_LOCATION" });
    }
    const view = (await getLoadView(db, code, fx.users.cc))!;
    expect(view.conversionOptions.map((o) => o.partNumber)).toEqual([
      `${BASE}-M1`,
      `${BASE}-M2`,
      `${BASE}-M7`,
    ]);
    expect(view.conversionOptions[1].next).toBe("42MC140 CNC OKUMA500 HMC#140 → 42SF000 SAND/FILE");
    expect((await getLoadView(db, code, fx.users.fork))!.conversionOptions).toEqual([]);
    expect((await errorOf(convert(code, [[`${BASE}-M1`, 10]], fx.users.admin))).code).toBe(
      "FORBIDDEN",
    );
  });

  it("300 → 100 M1 + 100 M2 + 100 M7: three new loads on their own routes, base closed", async () => {
    const code = await baseAtMachining();
    const r = await convert(code, [
      [`${BASE}-M1`, 100],
      [`${BASE}-M2`, 100],
      [`${BASE}-M7`, 100],
    ]);
    expect(r.remaining).toBe(0);
    expect(r.children.map((c) => c.partNumber)).toEqual([`${BASE}-M1`, `${BASE}-M2`, `${BASE}-M7`]);
    for (const c of r.children) expect(c.code).toMatch(/^LOAD-\d{6}$/);

    const base = await db.load.findUniqueOrThrow({ where: { code } });
    expect(base).toMatchObject({ quantity: 0, workflowState: "CLOSED" });

    // M2: 299 skipped, its machining step validated (100) and completed, next SAND/FILE.
    const m2 = await db.load.findUniqueOrThrow({
      where: { code: r.children[1].code },
      include: {
        product: true,
        shopOrder: true,
        steps: { orderBy: { position: "asc" }, include: { seals: true } },
        parentLinks: true,
      },
    });
    expect(m2).toMatchObject({ quantity: 100, workflowState: "WAITING", qualityState: "OK" });
    expect(m2.shopOrder.number).toBe("4240456/1");
    expect(m2.steps.map((s) => [s.processCodeSnapshot, s.status])).toEqual([
      ["42OT999", "SKIPPED"],
      ["42MC140", "COMPLETED"],
      ["42SF000", "PENDING"],
      ["42SH000", "PENDING"],
    ]);
    expect(m2.steps[1].seals).toMatchObject([{ type: "CYCLE", quantity: 100 }]);
    expect(m2.parentLinks).toMatchObject([
      { parentLoadId: base.id, quantity: 100, kind: "CONVERSION" },
    ]);
    await exec(fx.users.cc, r.children[1].code, { type: "CONFIRM_LOCATION" });
    const moved = (await getLoadView(db, r.children[1].code, fx.users.cc))!;
    expect(moved.currentStep?.label).toBe("42SF000 SAND/FILE");

    // M1: its machining is its last production step → the conversion (its count) sends it to
    // the warehouse entry (BR-55: no Quality; BR-54: SHIP is fulfilled at the dock).
    const m1 = (await getLoadView(db, r.children[0].code, fx.users.cc))!;
    expect(m1.requirement).toEqual({ kind: "WAREHOUSE_ENTRY" });
    expect(m1.inventoryState).toBe("PRE_WAREHOUSE");

    // Genealogy on the load screen: what the base became, and where each variant came from.
    const baseView = (await getLoadView(db, code, fx.users.cc))!;
    expect(baseView.lineage.map((l) => [l.direction, l.kind, l.partNumber, l.quantity])).toEqual([
      ["to", "CONVERSION", `${BASE}-M1`, 100],
      ["to", "CONVERSION", `${BASE}-M2`, 100],
      ["to", "CONVERSION", `${BASE}-M7`, 100],
    ]);
    expect(baseView.lineage[1].now).toEqual({
      quantity: 100,
      where: "42SF000 SAND/FILE",
      closed: false,
    });
    expect(m1.lineage).toMatchObject([
      { direction: "from", kind: "CONVERSION", code, partNumber: BASE, quantity: 100 },
    ]);
    expect(m1.lineage[0].now.closed).toBe(true);

    // History on both sides.
    const baseEvents = await db.loadEvent.findMany({
      where: { loadId: base.id },
      orderBy: { id: "asc" },
    });
    expect(baseEvents.at(-1)?.type).toBe("LOAD_CONVERTED");
    const m2Events = await db.loadEvent.findMany({
      where: { loadId: m2.id },
      orderBy: { id: "asc" },
    });
    expect(m2Events.map((e) => e.type)).toEqual([
      "LOAD_CONVERSION_CREATED",
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PROCESS_MOVED", // moved to SAND/FILE above
    ]);
  });

  it("partial: 300 → 200 M1; the 100 left stay as the base part, validated at machining", async () => {
    const code = await baseAtMachining();
    const r = await convert(code, [[`${BASE}-M1`, 200]]);
    expect(r.remaining).toBe(100);
    const base = await db.load.findUniqueOrThrow({
      where: { code },
      include: { currentStep: { include: { seals: true } } },
    });
    // 42MC136 is the base's last production step → the 100 left are counted there and the base
    // waits for its warehouse entry (BR-55).
    expect(base).toMatchObject({
      quantity: 100,
      workflowState: "ROUTE_COMPLETED",
      inventoryState: "PRE_WAREHOUSE",
      currentStepId: null,
    });
    const machining = await db.loadRouteStep.findFirstOrThrow({
      where: { load: { code }, processCodeSnapshot: "42MC136" },
      include: { seals: true },
    });
    expect(machining.status).toBe("COMPLETED");
    expect(machining.seals).toMatchObject([{ type: "CYCLE", quantity: 100 }]);
  });

  it("refuses: more than the load, not a variant, outside machining, already validated", async () => {
    const code = await baseAtMachining();
    expect(
      (
        await errorOf(
          convert(code, [
            [`${BASE}-M1`, 200],
            [`${BASE}-M2`, 101],
          ]),
        )
      ).message,
    ).toMatch(/suman 301/i);
    expect((await errorOf(convert(code, [["PN-2002", 10]]))).message).toMatch(/no es una variante/);
    await exec(fx.users.cc, code, { type: "CONFIRM_CYCLE" });
    // Counted at its last step it already left production (BR-55).
    expect((await errorOf(convert(code, [[`${BASE}-M1`, 10]]))).code).toBe("INVALID_STATE");

    const early = await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: BASE,
      shopOrderNumber: "4240457/1",
      quantity: 50,
    });
    expect((await errorOf(convert(early.code, [[`${BASE}-M1`, 10]]))).message).toMatch(
      /paso de maquinado/,
    );
    expect(await db.load.count({ where: { product: { partNumber: { contains: "-M" } } } })).toBe(0);
  });
});
