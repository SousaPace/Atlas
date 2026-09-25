import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { handleLoadCommand, availableCommands, type LoadCommand } from "./commands";
import { currentStep, type Actor, type LoadSnapshot } from "./snapshot";
import { displayStatus, nextRequirement } from "./status";
import {
  ADMIN,
  CC,
  FORK,
  QA,
  RCV,
  ROUTE_WITHOUT_900,
  WH,
  advanceToStep,
  newLoad,
  run,
  testCtx,
} from "../testing/fixtures";

function expectFail(s: LoadSnapshot, cmd: LoadCommand, who: Actor, code: string, msg?: RegExp) {
  try {
    handleLoadCommand(s, cmd, who, testCtx());
  } catch (e) {
    expect(e).toBeInstanceOf(DomainError);
    expect((e as DomainError).code).toBe(code);
    if (msg) expect((e as DomainError).message).toMatch(msg);
    return;
  }
  throw new Error(`Expected ${cmd.type} to fail with ${code}`);
}

describe("Cycle Counter validation (BR-07)", () => {
  it("confirm seals CC and completes a non-900 step without touching quantity", () => {
    const s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    const st = s.steps[0];
    expect(st.seals.CYCLE?.quantity).toBe(150);
    expect(st.seals.QUALITY).toBeUndefined();
    expect(st.status).toBe("COMPLETED");
    expect(s.quantity).toBe(150);
    expect(s.workflowState).toBe("WAITING");
    expect(s.version).toBe(2);
  });

  it("Cycle cannot seal the same step twice", () => {
    const s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "SEAL_DUPLICATE");
  });

  it("decrease keeps previous → new → delta and does not seal", () => {
    const d = handleLoadCommand(
      newLoad(),
      { type: "CHANGE_QUANTITY", newQuantity: 140, reason: "piezas dañadas" },
      CC,
      testCtx(),
    );
    expect(d.events).toHaveLength(1);
    expect(d.events[0]).toMatchObject({
      type: "QUANTITY_ADJUSTED",
      payload: { from: 150, to: 140, delta: -10, processCode: "100", cause: "DECREASE_BY_CC" },
    });
    expect(d.state.quantity).toBe(140);
    expect(d.state.steps[0].seals.CYCLE).toBeUndefined();
  });

  it("increase does not change quantity; it opens a discrepancy that blocks the load", () => {
    const s = run(
      newLoad(),
      { type: "CHANGE_QUANTITY", newQuantity: 160, reason: "conteo físico" },
      CC,
    );
    expect(s.quantity).toBe(150);
    expect(s.pendingDiscrepancy).toMatchObject({ previousQty: 150, proposedQty: 160 });
    expect(displayStatus(s)).toBe("BLOCKED");
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "LOAD_BLOCKED");
  });

  it("increase requires a reason", () => {
    expectFail(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 160 }, CC, "INVALID_INPUT");
  });

  it("nobody can resolve an increase until BR-17 is decided", () => {
    const s = run(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 160, reason: "x" }, CC);
    const cmd: LoadCommand = {
      type: "RESOLVE_INCREASE",
      discrepancyId: s.pendingDiscrepancy!.id,
      approve: true,
      note: "ok",
    };
    for (const who of [ADMIN, QA, CC])
      expectFail(s, cmd, who, "FORBIDDEN", /todavía no tiene un rol/);
  });

  it("same quantity via change is rejected (use Confirm)", () => {
    expectFail(
      newLoad(),
      { type: "CHANGE_QUANTITY", newQuantity: 150 },
      CC,
      "INVALID_INPUT",
      /Confirmar/,
    );
  });

  it("cancel records the reason and changes nothing else", () => {
    const before = newLoad();
    const d = handleLoadCommand(
      before,
      { type: "CANCEL_VALIDATION", reason: "caja dañada" },
      CC,
      testCtx(),
    );
    expect(d.events[0].type).toBe("VALIDATION_CANCELLED");
    expect({ ...d.state, version: before.version }).toEqual(before);
  });
});

describe("Quality only at process 900 (BR-05)", () => {
  it("Quality is not required nor allowed before 900", () => {
    const s = newLoad();
    expectFail(s, { type: "SEAL_QUALITY" }, QA, "SEAL_NOT_REQUIRED");
    expect(nextRequirement(s)).toEqual({ kind: "CYCLE_SEAL", step: "100 Inyección" });
  });

  it("900 requires CC first, then Quality; only then completes", () => {
    let s = advanceToStep(newLoad(), "900");
    expectFail(s, { type: "SEAL_QUALITY" }, QA, "SEAL_MISSING", /Cycle Counter debe validar/);
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    expect(currentStep(s)!.status).toBe("IN_PROCESS");
    expect(nextRequirement(s)).toEqual({ kind: "QUALITY_SEAL", step: "900 Inspección final" });
    s = run(s, { type: "SEAL_QUALITY" }, QA);
    expect(currentStep(s)!.status).toBe("COMPLETED");
  });

  it("move at 900 without Quality fails with an operator message", () => {
    let s = advanceToStep(newLoad(), "900");
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    expectFail(
      s,
      { type: "MOVE" },
      FORK,
      "SEAL_MISSING",
      /No puedes mover esta carga\. Falta sello de Calidad en 900 Inspección final/,
    );
  });

  it("Quality cannot seal twice", () => {
    let s = advanceToStep(newLoad(), "900");
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "SEAL_QUALITY" }, QA);
    expectFail(s, { type: "SEAL_QUALITY" }, QA, "SEAL_DUPLICATE");
  });
});

describe("moving", () => {
  it("move without CC seal fails", () => {
    expectFail(
      newLoad(),
      { type: "MOVE" },
      FORK,
      "SEAL_MISSING",
      /Falta sello de Cycle Counter en 100 Inyección/,
    );
  });

  it("move goes to the next step and marks arrival", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "MOVE" }, FORK);
    expect(currentStep(s)!.processCode).toBe("200");
    expect(currentStep(s)!.status).toBe("IN_PROCESS");
    expect(s.workflowState).toBe("IN_PROCESS");
  });
});

describe("roles (server-side authorization in the domain)", () => {
  it.each([
    [QA, { type: "CONFIRM_CYCLE" }],
    [FORK, { type: "CONFIRM_CYCLE" }],
    [ADMIN, { type: "CONFIRM_CYCLE" }],
    [CC, { type: "SEAL_QUALITY" }],
    [CC, { type: "MOVE" }],
    [FORK, { type: "PLACE_HOLD", reason: "x" }],
    [CC, { type: "RELEASE_HOLD", holdId: "h", comment: "x" }],
    [QA, { type: "APPROVE_RCV" }],
    [RCV, { type: "ENTER_WAREHOUSE" }],
  ] as [Actor, LoadCommand][])("%o cannot %o", (who, cmd) => {
    expectFail(newLoad(), cmd, who, "FORBIDDEN");
  });
});

describe("HOLD (BR-06)", () => {
  it.each([CC, QA, ADMIN])("%o can place a hold directly and it blocks immediately", (who) => {
    const s = run(newLoad(), { type: "PLACE_HOLD", reason: "Porosidad", comment: "ver lote" }, who);
    expect(s.qualityState).toBe("HOLD");
    expect(s.openHolds[0]).toMatchObject({
      reason: "Porosidad",
      location: "100 Inyección",
      createdById: who.userId,
    });
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "LOAD_ON_HOLD", /Porosidad/);
  });

  it("held load cannot move", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "PLACE_HOLD", reason: "Golpe" }, QA);
    expectFail(s, { type: "MOVE" }, FORK, "LOAD_ON_HOLD");
  });

  it("hold requires a reason", () => {
    expectFail(newLoad(), { type: "PLACE_HOLD", reason: "  " }, CC, "INVALID_INPUT");
  });

  it("CC can place but cannot release; Quality/Admin release with comment", () => {
    let s = run(newLoad(), { type: "PLACE_HOLD", reason: "Golpe" }, CC);
    const holdId = s.openHolds[0].id;
    expectFail(s, { type: "RELEASE_HOLD", holdId, comment: "ok" }, CC, "FORBIDDEN");
    expectFail(s, { type: "RELEASE_HOLD", holdId, comment: "" }, QA, "INVALID_INPUT");
    s = run(s, { type: "RELEASE_HOLD", holdId, comment: "Revisado, OK" }, ADMIN);
    expect(s.qualityState).toBe("OK");
    expect(s.openHolds).toHaveLength(0);
    expect(availableCommands(s, CC)).toContain("CONFIRM_CYCLE");
  });

  it("two holds: releasing one keeps the load on hold", () => {
    let s = run(newLoad(), { type: "PLACE_HOLD", reason: "A" }, CC);
    s = run(s, { type: "PLACE_HOLD", reason: "B" }, QA);
    s = run(s, { type: "RELEASE_HOLD", holdId: s.openHolds[0].id, comment: "ok" }, QA);
    expect(s.qualityState).toBe("HOLD");
  });
});

describe("RCV and warehouse", () => {
  function completeRoute(s: LoadSnapshot): LoadSnapshot {
    s = advanceToStep(s, "900");
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "SEAL_QUALITY" }, QA);
    return run(s, { type: "MOVE" }, FORK);
  }

  it("RCV before finishing the route fails", () => {
    expectFail(newLoad(), { type: "APPROVE_RCV" }, RCV, "INVALID_STATE", /pre-almacén/);
    const at900 = advanceToStep(newLoad(), "900");
    expectFail(at900, { type: "APPROVE_RCV" }, RCV, "INVALID_STATE");
  });

  it("last move goes to pre-warehouse", () => {
    const s = completeRoute(newLoad());
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(s.workflowState).toBe("ROUTE_COMPLETED");
    expect(s.currentStepId).toBeNull();
    expect(nextRequirement(s)).toEqual({ kind: "RCV" });
  });

  it("warehouse without RCV fails; with RCV succeeds", () => {
    let s = completeRoute(newLoad());
    expectFail(s, { type: "ENTER_WAREHOUSE" }, WH, "RCV_MISSING");
    s = run(s, { type: "APPROVE_RCV" }, RCV);
    expectFail(s, { type: "APPROVE_RCV" }, RCV, "SEAL_DUPLICATE");
    s = run(s, { type: "ENTER_WAREHOUSE" }, WH);
    expect(s.inventoryState).toBe("WAREHOUSE");
    expect(displayStatus(s)).toBe("COMPLETED");
  });

  it("warehouse before pre-warehouse fails", () => {
    expectFail(newLoad(), { type: "ENTER_WAREHOUSE" }, WH, "INVALID_STATE");
  });

  it("route without 900 reaches warehouse with no Quality seal at all (BR-18)", () => {
    let s = newLoad(ROUTE_WITHOUT_900);
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "MOVE" }, FORK);
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "MOVE" }, FORK);
    s = run(s, { type: "APPROVE_RCV" }, RCV);
    s = run(s, { type: "ENTER_WAREHOUSE" }, WH);
    expect(s.inventoryState).toBe("WAREHOUSE");
    expect(s.steps.every((st) => !st.seals.QUALITY)).toBe(true);
  });

  it("held load cannot get RCV nor enter warehouse", () => {
    let s = completeRoute(newLoad());
    s = run(s, { type: "PLACE_HOLD", reason: "Auditoría" }, QA);
    expectFail(s, { type: "APPROVE_RCV" }, RCV, "LOAD_ON_HOLD");
  });
});

describe("availableCommands", () => {
  it("shows only actions valid for role and state", () => {
    const s = newLoad();
    expect(availableCommands(s, CC)).toEqual(
      expect.arrayContaining([
        "CONFIRM_CYCLE",
        "CHANGE_QUANTITY",
        "CANCEL_VALIDATION",
        "PLACE_HOLD",
        "RECORD_TICKET_PRINT",
      ]),
    );
    expect(availableCommands(s, QA)).toEqual(["PLACE_HOLD"]);
    expect(availableCommands(s, FORK)).toEqual([]);
  });
});
