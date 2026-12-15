import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { tokenMatches } from "@/application/configuration/admin-api";
import {
  createWarehouseBoxes,
  editWarehouseBox,
  listWarehouseBoxes,
  removeWarehouseBox,
  warehouseBoxHistory,
  warehouseContractV1,
} from "@/application/warehouse";
import { importArgosWarehouse } from "@/application/warehouse-import";
import { id, resetDb, seedBasics, testDb, type Fixture } from "./helpers";

// FG/WIP warehouse taken over from Argos (2026-12-11, docs/WAREHOUSE.md).
const db = testDb();
let fx: Fixture;
const clock = () => new Date("2026-12-11T18:00:00Z");
const deps = () => ({ db, clock });

beforeEach(async () => {
  await resetDb(db);
  fx = await seedBasics(db);
});
afterAll(() => db.$disconnect());

const argosRow = (over: Record<string, unknown> = {}) => ({
  id: "1147",
  kind: "FG",
  part_number: "S33769210ZZ13",
  wip_step_code: null,
  wip_step_seq: null,
  rack: "AD21",
  side: "AD21",
  added_on: null,
  shop_order: null,
  shop_order_date: null,
  created_at: "2026-11-27T19:26:12.070Z",
  removed_at: null,
  removed_reason: null,
  position: null,
  updated_at: null,
  pieces: 630,
  ...over,
});

const capture = (over: Record<string, unknown> = {}) => ({
  clientActionId: id(),
  kind: "FG",
  partNumber: "PN-1001",
  wipStep: "",
  rack: "G/H",
  side: "G",
  position: "5",
  pieces: "100",
  addedOn: "2026-12-10",
  shopOrder: "",
  shopOrderDate: "",
  copies: 1,
  ...over,
});

describe("Argos import", () => {
  it("is idempotent, keeps every field, and updates what Argos changed", async () => {
    const rows = [
      argosRow(),
      argosRow({
        id: "7",
        kind: "WIP",
        rack: "E/F",
        side: "F",
        wip_step_code: "42TR000",
        wip_step_seq: 3,
        part_number: null,
        pieces: null,
      }),
    ];
    const first = await importArgosWarehouse(db, rows, { apply: true, source: "t" });
    expect(first).toMatchObject({ created: 2, updated: 0, unchanged: 0 });
    const again = await importArgosWarehouse(db, rows, { apply: true, source: "t" });
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(await db.warehouseBox.count()).toBe(2);

    const boxes = await listWarehouseBoxes(db);
    const wip = boxes.find((b) => b.legacyArgosId === 7)!;
    expect(wip).toMatchObject({
      partNumber: null,
      pieces: null,
      wipStepCode: "42TR000",
      wipStepSeq: 3,
      misplaced: "WIP en zona Racks · FG",
      missingFields: ["número de pieza", "posición", "piezas por caja", "fecha añadida"],
    });
    const fg = boxes.find((b) => b.legacyArgosId === 1147)!;
    expect(fg.createdAt).toBe("2026-11-27T19:26:12.070Z");
    expect(fg.missingFields).toEqual(["fecha añadida"]);

    const changed = await importArgosWarehouse(db, [argosRow({ pieces: 600 }), rows[1]], {
      apply: true,
      source: "t2",
    });
    expect(changed).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
    const h = await warehouseBoxHistory(db, fg.id);
    expect(h!.movements.map((m) => m.type)).toEqual(["IMPORT", "IMPORT"]);
    expect(h!.box.pieces).toBe(600);
  });

  it("dry-run writes nothing", async () => {
    const r = await importArgosWarehouse(db, [argosRow()], { apply: false, source: "t" });
    expect(r.created).toBe(1);
    expect(await db.warehouseBox.count()).toBe(0);
  });
});

describe("capture, edit, move, remove", () => {
  it("captures identical boxes, replays a double tap, and keeps 6 per position", async () => {
    const req = capture({ copies: 4 });
    const r = await createWarehouseBoxes(deps(), fx.users.wh, req);
    expect(r.ids).toHaveLength(4);
    expect((await createWarehouseBoxes(deps(), fx.users.wh, req)).ids).toEqual(r.ids);
    await expect(createWarehouseBoxes(deps(), fx.users.wh, capture({ copies: 3 }))).rejects.toThrow(
      "En G5 caben 6 cajas: ya hay 4, solo caben 2 más.",
    );
    expect(await db.warehouseBox.count()).toBe(4);
  });

  it("WIP step is checked against the current Atlas route", async () => {
    await expect(
      createWarehouseBoxes(
        deps(),
        fx.users.wh,
        capture({ kind: "WIP", rack: "A/B", side: "A", wipStep: "9" }),
      ),
    ).rejects.toThrow("Ese paso no está en la ruta de la pieza.");
    const ok = await createWarehouseBoxes(
      deps(),
      fx.users.wh,
      capture({ kind: "WIP", rack: "A/B", side: "A", wipStep: "2" }),
    );
    const [b] = await listWarehouseBoxes(db);
    expect(b).toMatchObject({ id: ok.ids[0], wipStepCode: "200", wipStepSeq: 2 });
  });

  it("only WAREHOUSE, ADMIN and SUPERADMIN change boxes", async () => {
    await expect(createWarehouseBoxes(deps(), fx.users.cc, capture())).rejects.toThrow(/no puede/);
    await createWarehouseBoxes(deps(), fx.users.admin, capture());
  });

  it("edit vs move, stale version, removal with reason, history", async () => {
    const [boxId] = (await createWarehouseBoxes(deps(), fx.users.wh, capture())).ids;
    await editWarehouseBox(deps(), fx.users.wh, {
      ...capture({ pieces: "90" }),
      id: boxId,
      version: 1,
    });
    await expect(
      editWarehouseBox(deps(), fx.users.wh, { ...capture(), id: boxId, version: 1 }),
    ).rejects.toThrow(/Otra persona/);
    await editWarehouseBox(deps(), fx.users.wh, {
      ...capture({ pieces: "90", rack: "K/L", side: "L", position: "7" }),
      id: boxId,
      version: 2,
    });
    await expect(
      removeWarehouseBox(deps(), fx.users.wh, {
        clientActionId: id(),
        id: boxId,
        version: 3,
        reason: " ",
      }),
    ).rejects.toThrow("Escribe el motivo de la baja.");
    await removeWarehouseBox(deps(), fx.users.wh, {
      clientActionId: id(),
      id: boxId,
      version: 3,
      reason: "Embarcada",
    });
    expect(await listWarehouseBoxes(db)).toHaveLength(0);
    const h = await warehouseBoxHistory(db, boxId);
    expect(h!.movements.map((m) => m.type)).toEqual(["REMOVE", "MOVE", "EDIT", "CREATE"]);
    expect(h!.movements[1].after).toMatchObject({ rack: "K/L", side: "L", position: 7 });
    expect(h!.box).toMatchObject({ removedReason: "Embarcada" });
    await expect(db.warehouseBox.delete({ where: { id: boxId } })).rejects.toThrow(/IMMUTABLE_ROW/);
  });
});

describe("read contract v1", () => {
  it("returns locations, active boxes and totals", async () => {
    await importArgosWarehouse(
      db,
      [
        argosRow(),
        argosRow({ id: "8", rack: "AD22", side: "AD22", kind: "WIP", removed_at: null }),
      ],
      { apply: true, source: "t" },
    );
    const c = await warehouseContractV1(db, clock());
    expect(c).toMatchObject({
      version: 1,
      source: "ATLAS",
      generatedAt: "2026-12-11T18:00:00.000Z",
    });
    expect(c.totals).toEqual({
      boxes: 2,
      wip: 1,
      fg: 1,
      pieces: 1260,
      misplaced: 0,
      incomplete: 2,
    });
    expect(c.locations.find((l) => l.rack === "AD21")).toMatchObject({
      capacity: null,
      zone: "AREA21_FG",
    });
    const ad22 = c.boxes.find((b) => b.legacyArgosId === 8)!;
    expect(ad22).toMatchObject({ misplaced: null, wipStep: null, loadCode: null });
  });

  it("token: only the right Bearer token opens it", () => {
    const sha = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"; // "test"
    expect(tokenMatches("Bearer test", sha)).toBe(true);
    expect(tokenMatches("Bearer nope", sha)).toBe(false);
    expect(tokenMatches("Bearer test", undefined)).toBe(false);
  });
});
