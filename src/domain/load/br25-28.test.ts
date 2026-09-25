import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { availableCommands, canPrintTicket, handleLoadCommand, type LoadCommand } from "./commands";
import { linkLoads, receiveReturn, splitForRework } from "./multi";
import { currentStep, type Actor, type LoadSnapshot } from "./snapshot";
import { nextRequirement } from "./status";
import {
  ADMIN,
  CC,
  FORK,
  QA,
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
const load = (code: string, qty = 100) => ({
  ...newLoad(ROUTE_WITH_900, qty),
  id: `id-${code}`,
  code,
});

function toWarehouse(s: LoadSnapshot): LoadSnapshot {
  s = advanceToStep(s, "900");
  s = run(s, { type: "CONFIRM_CYCLE" }, CC);
  s = run(s, { type: "SEAL_QUALITY" }, QA);
  s = run(s, { type: "MOVE" }, FORK);
  s = run(s, { type: "APPROVE_RCV" }, RCV);
  return run(s, { type: "ENTER_WAREHOUSE" }, WH);
}

function returnLoad(): LoadSnapshot {
  let orig = toWarehouse(load("LOAD-000001", 500));
  orig = run(
    orig,
    { type: "SHIP_QUANTITY", shipmentId: "s1", shipmentNumber: "SHP-000001", quantity: 500 },
    WH,
  );
  return receiveReturn(
    orig,
    {
      returnId: "ret-1",
      code: "RETURN-LOAD-000001-R1",
      quantity: 80,
      alreadyReturned: 0,
      shippedQuantity: 500,
      reason: "RMA",
      notes: null,
      shipment: { id: "s1", number: "SHP-000001", itemId: "it1", shipped: true },
    },
    QA,
    testCtx(),
  ).created.state;
}

describe("BR-25: link only between production loads in the same, clean situation", () => {
  const ok = () => [load("LOAD-000001"), load("LOAD-000002")] as const;

  it("baseline: same PN, process, validation state and remaining route → allowed, quantities add up", () => {
    const [a, b] = ok();
    const r = linkLoads(a, b, 100, FORK, testCtx());
    expect(r.target.state.quantity).toBe(200);
  });

  it.each([
    ["in warehouse", (s: LoadSnapshot) => toWarehouse(s), "INVALID_STATE", /producción/],
    [
      "in rework",
      (s: LoadSnapshot) =>
        run(
          advanceToStep(s, "200"),
          { type: "START_REWORK", quantity: 100, reason: "x", returnToPosition: 1 },
          QA,
        ),
      "INVALID_STATE",
      /retrabajo/,
    ],
    [
      "on HOLD",
      (s: LoadSnapshot) => run(s, { type: "PLACE_HOLD", reason: "x" }, QA),
      "LOAD_ON_HOLD",
      undefined,
    ],
    [
      "shipped",
      (s: LoadSnapshot) =>
        run(
          toWarehouse(s),
          { type: "SHIP_QUANTITY", shipmentId: "s", shipmentNumber: "SHP-000001", quantity: 100 },
          WH,
        ),
      "LOAD_CLOSED",
      undefined,
    ],
    [
      "with another PN",
      (s: LoadSnapshot) => ({ ...s, partNumber: "OTRO" }),
      "INVALID_STATE",
      /números de parte/,
    ],
  ] as const)("rejects a destination %s", (_label, mutate, code, msg) => {
    const [a, b] = ok();
    fails(() => linkLoads(a, mutate(b), 10, FORK, testCtx()), code, msg);
  });

  it("rejects the same PN in different processes even with identical routes", () => {
    const [a, b] = ok();
    fails(
      () => linkLoads(a, advanceToStep(b, "200"), 10, FORK, testCtx()),
      "INVALID_STATE",
      /procesos distintos/,
    );
  });

  it("origin keeps its id and history even when emptied (closed, not deleted)", () => {
    const [a, b] = ok();
    const r = linkLoads(a, b, 100, FORK, testCtx());
    expect(r.source.state).toMatchObject({
      id: a.id,
      code: a.code,
      quantity: 0,
      workflowState: "CLOSED",
    });
    expect(r.source.state.steps).toEqual(a.steps);
  });
});

describe("BR-26: returns go back to inventory only through RCV", () => {
  it("RESTOCK → pre-warehouse → RCV → warehouse; never available before RCV", () => {
    let r = run(
      returnLoad(),
      { type: "DISPOSITION_RETURN", resolution: "RESTOCK", note: "OK" },
      QA,
    );
    expect(r.inventoryState).toBe("PRE_WAREHOUSE");
    expect(nextRequirement(r)).toEqual({ kind: "RCV" });
    fails(() => cmd(r, { type: "ENTER_WAREHOUSE" }, WH), "RCV_MISSING");
    r = run(r, { type: "APPROVE_RCV" }, RCV);
    r = run(r, { type: "ENTER_WAREHOUSE" }, WH);
    expect(r.inventoryState).toBe("WAREHOUSE");
  });

  it("RCV rejection of a return places a HOLD; it does not enter inventory", () => {
    let r = run(
      returnLoad(),
      { type: "DISPOSITION_RETURN", resolution: "RESTOCK", note: "OK" },
      QA,
    );
    r = run(r, { type: "REJECT_RCV", reason: "Piezas golpeadas" }, RCV);
    expect(r).toMatchObject({ qualityState: "HOLD", inventoryState: "PRE_WAREHOUSE" });
    fails(() => cmd(r, { type: "ENTER_WAREHOUSE" }, WH), "LOAD_ON_HOLD");
  });

  it("the return HOLD can only be resolved by the disposition (no plain release, no side scrap)", () => {
    const r = returnLoad();
    const holdId = r.pendingReturn!.holdId;
    fails(
      () => cmd(r, { type: "RELEASE_HOLD", holdId, comment: "ok" }, QA),
      "INVALID_STATE",
      /disposición/,
    );
    fails(
      () => cmd(r, { type: "RESOLVE_HOLD_TO_SCRAP", holdId, quantity: 80, reason: "x" }, QA),
      "INVALID_STATE",
      /disposición/,
    );
    expect(availableCommands(r, QA)).not.toContain("RELEASE_HOLD");
    expect(availableCommands(r, QA)).toContain("DISPOSITION_RETURN");
  });
});

describe("BR-27: printing", () => {
  it("scope: CC and ADMIN any load; WAREHOUSE returns and its own material; others never", () => {
    const prod = newLoad();
    const wh = toWarehouse(newLoad());
    const ret = returnLoad();
    expect([prod, wh, ret].map((s) => canPrintTicket("CYCLE_COUNTER", s))).toEqual([
      true,
      true,
      true,
    ]);
    expect([prod, wh, ret].map((s) => canPrintTicket("ADMIN", s))).toEqual([true, true, true]);
    expect([prod, wh, ret].map((s) => canPrintTicket("WAREHOUSE", s))).toEqual([false, true, true]);
    for (const role of ["QUALITY", "FORKLIFT", "RCV"] as const) {
      fails(
        () => cmd(wh, { type: "RECORD_TICKET_PRINT", copies: 1, format: "X" }, actor(role)),
        "FORBIDDEN",
      );
    }
    fails(
      () => cmd(prod, { type: "RECORD_TICKET_PRINT", copies: 1, format: "X" }, WH),
      "FORBIDDEN",
      /Almacén solo imprime/,
    );
  });

  it("first print is PRINT; any later one is REPRINT with a mandatory reason; never a new load", () => {
    const s0 = newLoad();
    const p1 = cmd(s0, { type: "RECORD_TICKET_PRINT", copies: 1, format: "X" }, CC);
    expect(p1.events[0].payload).toMatchObject({ reprint: false, reason: null });
    expect(p1.state.printCount).toBe(1);
    fails(
      () => cmd(p1.state, { type: "RECORD_TICKET_PRINT", copies: 1, format: "X" }, ADMIN),
      "INVALID_INPUT",
      /motivo de la reimpresión/,
    );
    const p2 = cmd(
      p1.state,
      { type: "RECORD_TICKET_PRINT", copies: 1, format: "X", reason: "Etiqueta mojada" },
      ADMIN,
    );
    expect(p2.events).toHaveLength(1);
    expect(p2.events[0].payload).toMatchObject({ reprint: true, reason: "Etiqueta mojada" });
    expect(p2.state).toMatchObject({
      id: s0.id,
      code: s0.code,
      quantity: s0.quantity,
      printCount: 2,
    });
  });
});

describe("BR-28: one rework at a time, never over a HOLD; returns can be reworked", () => {
  it("rework (full or partial) is blocked while a HOLD is open", () => {
    const s = run(advanceToStep(newLoad(), "300"), { type: "PLACE_HOLD", reason: "Porosidad" }, QA);
    fails(
      () => cmd(s, { type: "START_REWORK", quantity: 150, reason: "x", returnToPosition: 1 }, QA),
      "LOAD_ON_HOLD",
    );
    fails(
      () =>
        splitForRework(
          s,
          { quantity: 10, reason: "x", returnToPosition: 1, childCode: "LOAD-000001-R1" },
          QA,
          testCtx(),
        ),
      "LOAD_ON_HOLD",
    );
  });

  it("a second rework (full or partial) is blocked while one is open", () => {
    const s = run(
      advanceToStep(newLoad(), "300"),
      { type: "START_REWORK", quantity: 150, reason: "x", returnToPosition: 1 },
      QA,
    );
    fails(
      () => cmd(s, { type: "START_REWORK", quantity: 150, reason: "y", returnToPosition: 1 }, QA),
      "INVALID_STATE",
      /ya está en retrabajo/,
    );
    fails(
      () =>
        splitForRework(
          s,
          { quantity: 10, reason: "y", returnToPosition: 1, childCode: "LOAD-000001-R1" },
          QA,
          testCtx(),
        ),
      "INVALID_STATE",
      /ya está en retrabajo/,
    );
  });

  it("a return goes to rework AS THE RETURN LOAD, using the original route as reference", () => {
    const r = returnLoad();
    const d = cmd(
      r,
      {
        type: "DISPOSITION_RETURN",
        resolution: "REWORK",
        note: "Rebabear de nuevo",
        returnToPosition: 3,
      },
      QA,
    );
    expect(d.events.map((e) => e.type)).toEqual([
      "RETURN_DISPOSITIONED",
      "HOLD_RELEASED",
      "REWORK_STARTED",
    ]);
    expect(d.events[1].payload).toMatchObject({ resolution: "RETURN_REWORK" });
    const s = d.state;
    expect(s).toMatchObject({
      code: "RETURN-LOAD-000001-R1",
      qualityState: "REWORK",
      inventoryState: "PRODUCTION",
      pendingReturn: null,
    });
    expect(s.steps.map((st) => [st.processCode, st.kind])).toEqual([
      ["300", "REWORK"],
      ["900", "REWORK"],
    ]);
    expect(currentStep(s)!.processCode).toBe("300");
    fails(
      () => cmd(r, { type: "DISPOSITION_RETURN", resolution: "REWORK", note: "x" }, QA),
      "INVALID_INPUT",
      /proceso al que regresa/,
    );
  });

  it("the original shipped load is never reopened for rework", () => {
    let orig = toWarehouse(load("LOAD-000001", 500));
    orig = run(
      orig,
      { type: "SHIP_QUANTITY", shipmentId: "s1", shipmentNumber: "SHP-000001", quantity: 500 },
      WH,
    );
    fails(
      () => cmd(orig, { type: "START_REWORK", quantity: 0, reason: "x", returnToPosition: 1 }, QA),
      "LOAD_CLOSED",
    );
  });
});
