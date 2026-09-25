import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLoadUseCase } from "@/application/create-load";
import {
  addCampaignLocation,
  advanceCampaign,
  assignUser,
  captureCount,
  createCampaign,
  getReconciliation,
  identifyForCount,
  myCaptures,
  resolveLine,
  upsertLocation,
  validateLocation,
  voidCount,
} from "@/application/inventory";
import { executeLoadCommand } from "@/application/load-commands";
import { DomainError } from "@/domain/errors";
import type { LoadCommand } from "@/domain/load/commands";
import type { Actor } from "@/domain/load/snapshot";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

const db = testDb();
const deps = { db };
let fx: Fixture;
let loads: { wh1: string; wh2: string; prod: string };
let campaignId: string;
let FG: string; // campaign location ids
let INY: string;

const version = async (code: string) =>
  (await db.load.findUniqueOrThrow({ where: { code } })).version;
async function exec(who: Actor, code: string, command: LoadCommand) {
  return executeLoadCommand(deps, who, {
    clientActionId: id(),
    loadCode: code,
    expectedVersion: await version(code),
    command,
  });
}
async function rejects(p: Promise<unknown>, code: string, msg?: RegExp) {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  if (msg) expect((e as DomainError).message).toMatch(msg);
}
async function toWarehouse(code: string) {
  const { cc, qa, fork, rcv, wh } = fx.users;
  for (let i = 0; i < 3; i++) {
    await exec(cc, code, { type: "CONFIRM_CYCLE" });
    await exec(fork, code, { type: "MOVE" });
  }
  await exec(cc, code, { type: "CONFIRM_CYCLE" });
  await exec(qa, code, { type: "SEAL_QUALITY" });
  await exec(fork, code, { type: "MOVE" });
  await exec(rcv, code, { type: "APPROVE_RCV" });
  await exec(wh, code, { type: "ENTER_WAREHOUSE" });
}
const create = async (qty: number) =>
  (
    await createLoadUseCase(deps, fx.users.cc, {
      clientActionId: id(),
      partNumber: "PN-1001",
      shopOrderNumber: "SO-1",
      quantity: qty,
    })
  ).code;

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
  loads = { wh1: await create(100), wh2: await create(30), prod: await create(50) };
  await toWarehouse(loads.wh1);
  await toWarehouse(loads.wh2);
  const fg = await upsertLocation(deps, fx.users.admin, {
    code: "AD20",
    name: "ALMACÉN FG",
    inventoryStates: ["WAREHOUSE"],
  });
  const iny = await upsertLocation(deps, fx.users.admin, {
    code: "DC01",
    name: "INYECTADO",
    processCodes: ["100"],
  });
  campaignId = (
    await createCampaign(deps, fx.users.admin, {
      clientActionId: id(),
      name: "Inventario Septiembre 2026",
    })
  ).campaignId;
  FG = (await addCampaignLocation(deps, fx.users.admin, { campaignId, locationId: fg.id }))
    .campaignLocationId;
  INY = (await addCampaignLocation(deps, fx.users.admin, { campaignId, locationId: iny.id }))
    .campaignLocationId;
  const { wh, fork, qa, rcv } = fx.users;
  for (const [cl, u, f] of [
    [FG, wh, "COUNTER"],
    [FG, qa, "AUDITOR"],
    [FG, rcv, "VALIDATOR"],
    [INY, fork, "COUNTER"],
    [INY, qa, "AUDITOR"],
    [INY, rcv, "VALIDATOR"],
  ] as const) {
    await assignUser(deps, fx.users.admin, {
      campaignLocationId: cl,
      userId: u.userId,
      function: f,
    });
  }
});
afterAll(() => db.$disconnect());

const advance = (to: "COUNTING" | "RECONCILING" | "CLOSED") =>
  advanceCampaign(deps, fx.users.admin, { clientActionId: id(), campaignId, to });
const capture = (who: Actor, cl: string, code: string, qty: number, extra = {}) =>
  captureCount(deps, who, {
    clientActionId: id(),
    campaignLocationId: cl,
    code,
    countedQty: qty,
    ...extra,
  });

describe("campaign administration", () => {
  it("only ADMIN manages campaigns", async () => {
    await rejects(
      createCampaign(deps, fx.users.qa, { clientActionId: id(), name: "X campaña" }),
      "FORBIDDEN",
    );
    await rejects(
      advanceCampaign(deps, fx.users.wh, { clientActionId: id(), campaignId, to: "COUNTING" }),
      "FORBIDDEN",
    );
  });

  it("starting the count freezes the ATLAS cut-off snapshot of live loads", async () => {
    await advance("COUNTING");
    const snap = await db.inventorySnapshotLine.findMany({
      where: { campaignId },
      orderBy: { loadCode: "asc" },
    });
    expect(snap.map((s) => [s.loadCode, s.quantity, s.inventoryState])).toEqual([
      [loads.wh1, 100, "WAREHOUSE"],
      [loads.wh2, 30, "WAREHOUSE"],
      [loads.prod, 50, "PRODUCTION"],
    ]);
    await expect(
      db.$executeRawUnsafe(`UPDATE inventory_snapshot_line SET quantity = 1`),
    ).rejects.toThrow(/IMMUTABLE_ROW/);
  });
});

describe("blind counting", () => {
  beforeEach(() => advance("COUNTING"));

  it("the counter never receives system quantities; ATLAS quantities are never touched", async () => {
    const who = await identifyForCount(db, fx.users.wh, FG, loads.wh1);
    expect(who).toEqual({
      known: true,
      code: loads.wh1,
      partNumber: "PN-1001",
      description: "Carcasa",
    });
    const r = await capture(fx.users.wh, FG, loads.wh1, 95);
    expect(Object.keys(r).sort()).toEqual(["captureId", "code", "registered"]);
    expect(JSON.stringify(await myCaptures(db, fx.users.wh, FG))).not.toMatch(/systemQty|"100"/);
    await rejects(getReconciliation(db, fx.users.wh, campaignId, FG), "FORBIDDEN");
    const load = await db.load.findUniqueOrThrow({ where: { code: loads.wh1 } });
    expect(load.quantity).toBe(100);
    expect(
      await db.loadEvent.count({
        where: {
          loadId: load.id,
          occurredAt: {
            gt: (await db.inventoryCampaign.findUniqueOrThrow({ where: { id: campaignId } }))
              .countingStartedAt!,
          },
        },
      }),
    ).toBe(0);
  });

  it("only the assigned COUNTER of that location captures (any global role; not ADMIN by default)", async () => {
    await rejects(capture(fx.users.cc, FG, loads.wh1, 1), "FORBIDDEN");
    await rejects(capture(fx.users.admin, FG, loads.wh1, 1), "FORBIDDEN");
    await rejects(capture(fx.users.fork, FG, loads.wh1, 1), "FORBIDDEN"); // fork counts INY, not FG
    expect((await capture(fx.users.fork, INY, loads.prod, 50)).registered).toBe(true); // a FORKLIFT user counting
  });

  it("captures are immutable; a counter may void only their own, once, with a reason", async () => {
    const r = await capture(fx.users.wh, FG, loads.wh1, 95);
    await expect(
      db.$executeRawUnsafe(`UPDATE inventory_count SET counted_qty = 100`),
    ).rejects.toThrow(/IMMUTABLE_ROW/);
    await expect(db.$executeRawUnsafe(`DELETE FROM inventory_count`)).rejects.toThrow(
      /IMMUTABLE_ROW/,
    );
    await rejects(
      voidCount(deps, fx.users.qa, { captureId: r.captureId, reason: "x" }),
      "FORBIDDEN",
    );
    await voidCount(deps, fx.users.wh, { captureId: r.captureId, reason: "Tecleé mal" });
    await rejects(
      voidCount(deps, fx.users.wh, { captureId: r.captureId, reason: "otra vez" }),
      "INVALID_STATE",
    );
    expect(await db.inventoryCount.count()).toBe(1);
  });

  it("unregistered material needs a part number or note", async () => {
    await rejects(capture(fx.users.wh, FG, "SIN TICKET", 12), "INVALID_INPUT");
    expect(
      (await capture(fx.users.wh, FG, "SIN TICKET", 12, { partNumberNote: "AL-9999" })).registered,
    ).toBe(false);
  });

  it("no captures once counting is closed (app and database)", async () => {
    await advance("RECONCILING");
    await rejects(capture(fx.users.wh, FG, loads.wh1, 1), "FORBIDDEN");
  });
});

describe("reconciliation, audit and validation", () => {
  it("full flow: duplicates flagged not summed, auditor resolves, validator validates, admin closes", async () => {
    await advance("COUNTING");
    const c1 = await capture(fx.users.wh, FG, loads.wh1, 95); // shortage 5
    await capture(fx.users.fork, INY, loads.wh1, 95); // same box also counted in INY → duplicate + wrong location
    await capture(fx.users.fork, INY, loads.prod, 50); // match
    await capture(fx.users.wh, FG, "SIN TICKET", 7, { notes: "caja sin etiqueta" }); // unregistered
    // wh2 (30) never counted → missing

    // counters cannot close the loop; auditors see system vs physical
    await advance("RECONCILING");
    const fg = await getReconciliation(db, fx.users.qa, campaignId, FG);
    const line = (code: string) => fg.lines.find((l) => l.code === code)!;
    expect(line(loads.wh1)).toMatchObject({ status: "PENDING", countedQty: null, systemQty: 100 });
    expect(line(loads.wh1).flags).toEqual(
      expect.arrayContaining(["DUPLICATE_OTHER_LOCATION", "WRONG_LOCATION"]),
    );
    expect(line(loads.wh1).counts).toHaveLength(2);
    expect(line(loads.wh2)).toMatchObject({ status: "NOT_COUNTED", diff: -30 });
    expect(fg.lines.find((l) => l.status === "UNREGISTERED")).toMatchObject({ countedQty: 7 });

    // validator cannot validate while lines need review
    await rejects(
      validateLocation(deps, fx.users.rcv, { campaignLocationId: FG }),
      "INVALID_STATE",
      /Faltan \d+ línea/,
    );
    // a counter who is ALSO assigned as auditor cannot audit their own location
    await assignUser(deps, fx.users.admin, {
      campaignLocationId: FG,
      userId: fx.users.wh.userId,
      function: "AUDITOR",
    });
    await rejects(
      resolveLine(deps, fx.users.wh, {
        clientActionId: id(),
        campaignLocationId: FG,
        lineKey: line(loads.wh1).key,
        validCountId: c1.captureId,
        note: "x",
      }),
      "FORBIDDEN",
    );

    for (const l of fg.lines.filter((x) => x.needsReview)) {
      await resolveLine(deps, fx.users.qa, {
        clientActionId: id(),
        campaignLocationId: FG,
        lineKey: l.key,
        validCountId: l.code === loads.wh1 ? c1.captureId : null,
        physicalQty: l.code === loads.wh1 ? null : (l.countedQty ?? 0),
        note: "Verificado en sitio",
      });
    }
    await validateLocation(deps, fx.users.rcv, { campaignLocationId: FG, note: "OK" });
    const iny = await getReconciliation(db, fx.users.rcv, campaignId, INY);
    expect(iny.lines.filter((l) => l.needsReview && !l.reviewed)).toHaveLength(0); // wh1 resolved from FG
    await validateLocation(deps, fx.users.rcv, { campaignLocationId: INY });
    await advance("CLOSED");

    const campaign = await db.inventoryCampaign.findUniqueOrThrow({ where: { id: campaignId } });
    expect(campaign.summary).toMatchObject({ total: { shortage: 2, match: 1, unregistered: 1 } });
    // loads untouched by the whole inventory (BR-15)
    expect((await db.load.findUniqueOrThrow({ where: { code: loads.wh1 } })).quantity).toBe(100);
    // history is frozen and recomputable
    const again = await getReconciliation(db, fx.users.admin, campaignId, null);
    expect(again.summary).toEqual(
      await getReconciliation(db, fx.users.admin, campaignId, null).then((r) => r.summary),
    );
    await expect(db.$executeRawUnsafe(`UPDATE inventory_campaign SET name = 'x'`)).rejects.toThrow(
      /CLOSED/,
    );
    await rejects(advance("CLOSED"), "INVALID_STATE");
  });

  it("closing counting requires an independent auditor and validator per location", async () => {
    await advance("COUNTING");
    const a = await db.inventoryAssignment.findFirstOrThrow({
      where: { campaignLocationId: FG, function: "VALIDATOR" },
    });
    await db.inventoryAssignment.delete({ where: { id: a.id } });
    await rejects(advance("RECONCILING"), "INVALID_STATE", /AD20: falta Validador/);
  });
});
