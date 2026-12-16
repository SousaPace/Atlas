import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { handleLoadCommand, type LoadCommand } from "./commands";
import { linkLoads, receiveReturn, splitForRework } from "./multi";
import { currentStep, type Actor, type LoadSnapshot } from "./snapshot";
import { displayStatus, nextRequirement } from "./status";
import {
  ADMIN,
  CC,
  FORK,
  RCV,
  ROUTE_WITH_900,
  WH,
  actor,
  advanceToStep,
  newLoad,
  run,
  testCtx,
} from "../testing/fixtures";

function fails(fn: () => unknown, code: string, msg?: RegExp) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe(code);
    if (msg) expect((e as DomainError).message).toMatch(msg);
    return;
  }
  throw new Error(`expected ${code}`);
}
const cmd = (s: LoadSnapshot, c: LoadCommand, who: Actor) =>
  handleLoadCommand(s, c, who, testCtx());

function toWarehouse(s: LoadSnapshot): LoadSnapshot {
  s = advanceToStep(s, "900");
  s = run(s, { type: "CONFIRM_CYCLE" }, CC); // BR-55: last count → warehouse entry
  return run(s, { type: "ENTER_WAREHOUSE" }, WH);
}

describe("scrap vs quantity loss", () => {
  it("Cycle Counter cannot declare scrap (only record a count loss)", () => {
    fails(
      () => cmd(newLoad(), { type: "RECORD_SCRAP", quantity: 5, reason: "x" }, CC),
      "FORBIDDEN",
    );
    const loss = cmd(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 140, reason: "x" }, CC);
    expect(loss.events.map((e) => e.type)).toEqual(["QUANTITY_ADJUSTED"]);
  });

  it.each([ADMIN, ADMIN])("%o records partial scrap with reason and location", (who) => {
    const d = cmd(newLoad(), { type: "RECORD_SCRAP", quantity: 30, reason: "Rechupe" }, who);
    expect(d.events[0]).toMatchObject({
      type: "SCRAP_RECORDED",
      payload: {
        quantity: 30,
        from: 150,
        to: 120,
        reason: "Rechupe",
        location: "100 Inyección",
        holdId: null,
      },
    });
    expect(d.state.quantity).toBe(120);
    expect(d.state.qualityState).toBe("OK");
  });

  it("scrapping everything leaves a terminal DEPLETED/SCRAP load", () => {
    const d = cmd(newLoad(), { type: "RECORD_SCRAP", quantity: 150, reason: "Colada mala" }, ADMIN);
    expect(d.events.map((e) => e.type)).toEqual(["SCRAP_RECORDED", "LOAD_DEPLETED"]);
    expect(d.state).toMatchObject({
      quantity: 0,
      workflowState: "DEPLETED",
      qualityState: "SCRAP",
    });
    expect(displayStatus(d.state)).toBe("DEPLETED");
  });

  it("scrap cannot exceed the load nor be used to dodge a HOLD", () => {
    fails(
      () => cmd(newLoad(), { type: "RECORD_SCRAP", quantity: 151, reason: "x" }, ADMIN),
      "INVALID_INPUT",
    );
    const held = run(newLoad(), { type: "PLACE_HOLD", reason: "Porosidad" }, ADMIN);
    fails(() => cmd(held, { type: "RECORD_SCRAP", quantity: 10, reason: "x" }, ADMIN), "LOAD_ON_HOLD");
  });

  it("explicit HOLD resolution to scrap is audited as both release and scrap", () => {
    const held = run(newLoad(), { type: "PLACE_HOLD", reason: "Porosidad" }, CC);
    const holdId = held.openHolds[0].id;
    fails(
      () => cmd(held, { type: "RESOLVE_HOLD_TO_SCRAP", holdId, quantity: 40, reason: "x" }, CC),
      "FORBIDDEN",
    );
    const d = cmd(
      held,
      { type: "RESOLVE_HOLD_TO_SCRAP", holdId, quantity: 40, reason: "Poros confirmados" },
      ADMIN,
    );
    expect(d.events.map((e) => e.type)).toEqual(["HOLD_RELEASED", "SCRAP_RECORDED"]);
    expect(d.events[0].payload).toMatchObject({ resolution: "SCRAP" });
    expect(d.events[1].payload).toMatchObject({ holdId, quantity: 40 });
    expect(d.state).toMatchObject({ quantity: 110, qualityState: "OK", openHolds: [] });
  });
});

describe("full rework (BR-04, BR-20)", () => {
  it("only Quality/Admin; CC and Forklift cannot", () => {
    const s = advanceToStep(newLoad(), "300");
    for (const who of [CC, FORK, RCV, WH]) {
      fails(
        () =>
          cmd(s, { type: "START_REWORK", quantity: 150, reason: "x", returnToPosition: 1 }, who),
        "FORBIDDEN",
      );
    }
  });

  it("returns to X and repeats X and the rest; originals are skipped, never deleted", () => {
    let s = advanceToStep(newLoad(), "300"); // 100, 200 completed; at 300
    const d = cmd(
      s,
      { type: "START_REWORK", quantity: 150, reason: "Medida fuera", returnToPosition: 2 },
      ADMIN,
    );
    s = d.state;
    expect(s.steps.map((st) => [st.processCode, st.kind, st.status])).toEqual([
      ["100", "NORMAL", "COMPLETED"],
      ["200", "NORMAL", "COMPLETED"],
      ["300", "NORMAL", "SKIPPED"],
      ["900", "NORMAL", "SKIPPED"],
      ["200", "REWORK", "IN_PROCESS"],
      ["300", "REWORK", "PENDING"],
      ["900", "REWORK", "PENDING"],
    ]);
    expect(s.qualityState).toBe("REWORK");
    expect(displayStatus(s)).toBe("REWORK");
    expect(currentStep(s)!.processCode).toBe("200");
    expect(d.events[0].payload).toMatchObject({
      administrative: true, // BR-55: only administration starts reworks now
      returnToProcessCode: "200",
    });
  });

  it("cannot return to a process not yet done", () => {
    const s = advanceToStep(newLoad(), "300");
    fails(
      () => cmd(s, { type: "START_REWORK", quantity: 150, reason: "x", returnToPosition: 3 }, ADMIN),
      "INVALID_INPUT",
    );
  });

  it("from the warehouse: back to production, completes with the route, then pre-warehouse", () => {
    let s = toWarehouse(newLoad());
    s = run(
      s,
      { type: "START_REWORK", quantity: 150, reason: "Reclamo interno", returnToPosition: 4 },
      ADMIN,
    );
    expect(s).toMatchObject({
      inventoryState: "PRODUCTION",
      qualityState: "REWORK",
    });
    // BR-55: the Cycle Counter confirms where the rework starts, then counts it.
    s = run(s, { type: "CONFIRM_LOCATION" }, CC);
    const d = cmd(s, { type: "CONFIRM_CYCLE" }, CC);
    expect(d.events.map((e) => e.type)).toEqual([
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "REWORK_COMPLETED",
      "PRE_WAREHOUSE_ENTERED",
    ]);
    s = d.state;
    expect(s.qualityState).toBe("OK");
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(nextRequirement(s)).toEqual({ kind: "WAREHOUSE_ENTRY" });
  });

  it("a load already in rework cannot start another", () => {
    let s = advanceToStep(newLoad(), "300");
    s = run(s, { type: "START_REWORK", quantity: 150, reason: "x", returnToPosition: 1 }, ADMIN);
    fails(
      () => cmd(s, { type: "START_REWORK", quantity: 150, reason: "y", returnToPosition: 1 }, ADMIN),
      "INVALID_STATE",
    );
  });
});

describe("partial rework split (BR-04b)", () => {
  it("parent keeps ID and remainder; child LOAD-…-R1 runs the rework route; genealogy links them", () => {
    const parent = advanceToStep(newLoad(ROUTE_WITH_900, 200), "900");
    const r = splitForRework(
      parent,
      { quantity: 50, reason: "Rebaba", returnToPosition: 2, childCode: "LOAD-000001-R1" },
      ADMIN,
      testCtx(),
    );
    expect(r.parent.state.quantity).toBe(150);
    expect(r.parent.state.code).toBe(parent.code);
    expect(r.parent.events[0]).toMatchObject({
      type: "REWORK_SPLIT",
      payload: { childCode: "LOAD-000001-R1", from: 200, to: 150 },
    });
    expect(r.child.state).toMatchObject({
      code: "LOAD-000001-R1",
      quantity: 50,
      qualityState: "REWORK",
      version: 1,
    });
    expect(r.child.state.steps.map((st) => [st.processCode, st.kind])).toEqual([
      ["200", "REWORK"],
      ["300", "REWORK"],
      ["900", "REWORK"],
    ]);
    // history is NOT copied: the child only has its own creation events
    expect(r.child.events.map((e) => e.type)).toEqual(["LOAD_SPLIT_CREATED", "REWORK_STARTED"]);
    expect(r.lineage).toEqual({
      parentLoadId: parent.id,
      childLoadId: r.child.state.id,
      quantity: 50,
      kind: "SPLIT",
      childRevision: 0,
    });
  });

  it("partial quantity must be less than the whole load", () => {
    const parent = advanceToStep(newLoad(ROUTE_WITH_900, 200), "300");
    for (const q of [0, 200, 250]) {
      fails(
        () =>
          splitForRework(
            parent,
            { quantity: q, reason: "x", returnToPosition: 1, childCode: "LOAD-000001-R1" },
            ADMIN,
            testCtx(),
          ),
        "INVALID_INPUT",
      );
    }
    fails(
      () =>
        splitForRework(
          parent,
          { quantity: 10, reason: "x", returnToPosition: 1, childCode: "LOAD-000001-R1" },
          CC,
          testCtx(),
        ),
      "FORBIDDEN",
    );
  });
});

describe("link (BR-02, BR-03, BR-20, BR-25)", () => {
  const load = (code: string, qty: number) => ({
    ...newLoad(ROUTE_WITH_900, qty),
    id: `id-${code}`,
    code,
  });

  it("only FORKLIFT links", () => {
    fails(
      () => linkLoads(load("LOAD-000001", 150), load("LOAD-000002", 210), 150, CC, testCtx()),
      "FORBIDDEN",
    );
  });

  it("A (150) fully into B (210): B = 360 with revision m1; A closed but kept; lineage recorded", () => {
    const r = linkLoads(load("LOAD-000001", 150), load("LOAD-000002", 210), 150, FORK, testCtx());
    expect(r.target.state).toMatchObject({ code: "LOAD-000002", quantity: 360, revision: 1 });
    expect(r.source.state).toMatchObject({
      code: "LOAD-000001",
      quantity: 0,
      workflowState: "CLOSED",
    });
    expect(r.lineage).toMatchObject({ kind: "MERGE", quantity: 150, childRevision: 1 });
  });

  it("partial take leaves A active with the remainder", () => {
    const r = linkLoads(load("LOAD-000001", 150), load("LOAD-000002", 210), 50, FORK, testCtx());
    expect(r.source.state).toMatchObject({ quantity: 100, workflowState: "IN_PROCESS" });
    expect(r.target.state.quantity).toBe(260);
  });

  it("rejects different PN, different step, mixed validation, holds and bad quantities", () => {
    const a = load("LOAD-000001", 150);
    fails(
      () => linkLoads(a, { ...load("LOAD-000002", 10), partNumber: "PN-X" }, 10, FORK, testCtx()),
      "INVALID_STATE",
      /números de parte/,
    );
    fails(
      () => linkLoads(a, advanceToStep(load("LOAD-000002", 10), "200"), 10, FORK, testCtx()),
      "INVALID_STATE",
      /procesos distintos/,
    );
    const validated = run(load("LOAD-000002", 10), { type: "CONFIRM_CYCLE" }, CC);
    fails(
      () => linkLoads(a, validated, 10, FORK, testCtx()),
      "INVALID_STATE",
      /validada con una sin validar/,
    );
    const held = run(load("LOAD-000002", 10), { type: "PLACE_HOLD", reason: "x" }, ADMIN);
    fails(() => linkLoads(a, held, 10, FORK, testCtx()), "LOAD_ON_HOLD");
    fails(() => linkLoads(a, load("LOAD-000002", 10), 151, FORK, testCtx()), "INVALID_INPUT");
    fails(() => linkLoads(a, a, 1, FORK, testCtx()), "INVALID_INPUT", /misma carga/);
  });
});

describe("PN correction (BR-11)", () => {
  it("ADMIN only; keeps previous PN in the event; frozen route untouched", () => {
    const s = advanceToStep(newLoad(), "200");
    const c: LoadCommand = {
      type: "CORRECT_PART_NUMBER",
      toProductId: "prod-2",
      toPartNumber: "PN-2002",
      toProductActive: true,
      reason: "Etiqueta equivocada",
    };
    fails(() => cmd(s, c, CC), "FORBIDDEN");
    const d = cmd(s, c, ADMIN);
    expect(d.events[0]).toEqual({
      type: "PN_CORRECTED",
      payload: {
        from: "PN-1001",
        to: "PN-2002",
        fromProductId: "prod-1",
        toProductId: "prod-2",
        reason: "Etiqueta equivocada",
      },
    });
    expect(d.state.partNumber).toBe("PN-2002");
    expect(d.state.steps).toEqual(s.steps);
    fails(() => cmd(s, { ...c, reason: " " }, ADMIN), "INVALID_INPUT");
  });
});

describe("shipments (BR-13)", () => {
  it("partial shipment keeps the remainder in inventory; full shipment closes the load", () => {
    let s = toWarehouse(newLoad(ROUTE_WITH_900, 500));
    s = run(
      s,
      { type: "SHIP_QUANTITY", shipmentId: "sh1", shipmentNumber: "SHP-000001", quantity: 300 },
      WH,
    );
    expect(s).toMatchObject({
      quantity: 200,
      inventoryState: "WAREHOUSE",
      shipmentState: "PARTIALLY_SHIPPED",
    });
    s = run(
      s,
      { type: "SHIP_QUANTITY", shipmentId: "sh2", shipmentNumber: "SHP-000002", quantity: 200 },
      ADMIN,
    );
    expect(s).toMatchObject({
      quantity: 0,
      inventoryState: "OUT",
      workflowState: "CLOSED",
      shipmentState: "SHIPPED",
    });
  });

  it("only from the warehouse, never on hold, never above stock", () => {
    const c: LoadCommand = {
      type: "SHIP_QUANTITY",
      shipmentId: "s",
      shipmentNumber: "SHP-000001",
      quantity: 10,
    };
    fails(() => cmd(newLoad(), c, WH), "INVALID_STATE");
    const wh = toWarehouse(newLoad());
    fails(() => cmd(wh, { ...c, quantity: 151 }, WH), "INVALID_INPUT");
    fails(() => cmd(run(wh, { type: "PLACE_HOLD", reason: "x" }, ADMIN), c, WH), "LOAD_ON_HOLD");
    // BR-52: forklift drivers close shipments at the dock; cycle counters cannot
    fails(() => cmd(wh, c, CC), "FORBIDDEN");
  });
});

describe("customer returns (BR-14, BR-26)", () => {
  function shippedOriginal() {
    let s = toWarehouse(newLoad(ROUTE_WITH_900, 500));
    s = run(
      s,
      { type: "SHIP_QUANTITY", shipmentId: "sh1", shipmentNumber: "SHP-000001", quantity: 500 },
      WH,
    );
    return s;
  }
  const input = {
    returnId: "ret-1",
    code: "RETURN-LOAD-000001-R1",
    quantity: 80,
    alreadyReturned: 0,
    shippedQuantity: 500,
    reason: "RMA" as const,
    notes: "Cliente reporta poros",
    shipment: { id: "sh1", number: "SHP-000001", itemId: "it1", shipped: true },
  };

  it("creates a NEW load on HOLD in pre-warehouse, linked to the original; original not reactivated", () => {
    const orig = shippedOriginal();
    const r = receiveReturn(orig, input, ADMIN, testCtx());
    expect(r.original.state).toMatchObject({
      workflowState: "CLOSED",
      inventoryState: "OUT",
      quantity: 0,
    });
    expect(r.original.events[0]).toMatchObject({
      type: "RETURN_RECEIVED",
      payload: { quantity: 80, returnLoadCode: "RETURN-LOAD-000001-R1" },
    });
    expect(r.created.state).toMatchObject({
      code: "RETURN-LOAD-000001-R1",
      quantity: 80,
      inventoryState: "PRE_WAREHOUSE",
      qualityState: "HOLD",
    });
    expect(r.lineage).toMatchObject({ parentLoadId: orig.id, kind: "RETURN", quantity: 80 });
  });

  it("partial returns cannot exceed what was shipped", () => {
    const orig = shippedOriginal();
    fails(
      () => receiveReturn(orig, { ...input, quantity: 81, alreadyReturned: 420 }, ADMIN, testCtx()),
      "INVALID_INPUT",
      /entre 1 y 80/,
    );
    fails(() => receiveReturn(orig, input, CC, testCtx()), "FORBIDDEN"); // BR-55: WH + Admin
  });

  it("RESTOCK releases the return hold and goes through pre-warehouse to the warehouse", () => {
    let ret = receiveReturn(shippedOriginal(), input, ADMIN, testCtx()).created.state;
    fails(
      () => cmd(ret, { type: "DISPOSITION_RETURN", resolution: "RESTOCK", note: "ok" }, CC),
      "FORBIDDEN",
    );
    ret = run(ret, { type: "DISPOSITION_RETURN", resolution: "RESTOCK", note: "Material OK" }, ADMIN);
    expect(ret).toMatchObject({ qualityState: "OK", pendingReturn: null });
    expect(nextRequirement(ret)).toEqual({ kind: "WAREHOUSE_ENTRY" });
    ret = run(ret, { type: "ENTER_WAREHOUSE" }, WH);
    expect(ret.inventoryState).toBe("WAREHOUSE");
  });

  it("RMA → SCRAP is explicit and leaves the return load DEPLETED/SCRAP", () => {
    const ret = receiveReturn(shippedOriginal(), input, ADMIN, testCtx()).created.state;
    const d = cmd(
      ret,
      { type: "DISPOSITION_RETURN", resolution: "SCRAP", note: "RMA a chatarra" },
      ADMIN,
    );
    expect(d.events.map((e) => e.type)).toEqual([
      "RETURN_DISPOSITIONED",
      "HOLD_RELEASED",
      "SCRAP_RECORDED",
      "LOAD_DEPLETED",
    ]);
    expect(d.state).toMatchObject({
      quantity: 0,
      workflowState: "DEPLETED",
      qualityState: "SCRAP",
    });
  });
});

describe("available commands never include internal steps", () => {
  it("warehouse sees no SHIP_QUANTITY button on a load", async () => {
    const { availableCommands } = await import("./commands");
    expect(availableCommands(toWarehouse(newLoad()), actor("WAREHOUSE"))).not.toContain(
      "SHIP_QUANTITY",
    );
  });
});
