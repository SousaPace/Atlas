import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { handleLoadCommand, availableCommands, relocationPlan, type LoadCommand } from "./commands";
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
  completeRoute,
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

  it("only ADMIN resolves an increase (BR-17); Quality and CC cannot", () => {
    const s = run(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 160, reason: "x" }, CC);
    const cmd: LoadCommand = {
      type: "RESOLVE_INCREASE",
      discrepancyId: s.pendingDiscrepancy!.id,
      approve: true,
      note: "ok",
    };
    for (const who of [QA, CC, FORK]) expectFail(s, cmd, who, "FORBIDDEN");
  });

  it("ADMIN approval updates quantity with history and unblocks", () => {
    let s = run(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 160, reason: "sobrante" }, CC);
    const d = handleLoadCommand(
      s,
      {
        type: "RESOLVE_INCREASE",
        discrepancyId: s.pendingDiscrepancy!.id,
        approve: true,
        note: "verificado",
      },
      ADMIN,
      testCtx(),
    );
    expect(d.events[0]).toMatchObject({
      type: "QUANTITY_ADJUSTED",
      payload: { from: 150, to: 160, delta: 10, cause: "INCREASE_APPROVED" },
    });
    s = d.state;
    expect(s.quantity).toBe(160);
    expect(s.pendingDiscrepancy).toBeNull();
    expect(availableCommands(s, CC)).toContain("CONFIRM_CYCLE");
  });

  it("ADMIN rejection keeps the previous quantity and unblocks", () => {
    let s = run(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 160, reason: "sobrante" }, CC);
    s = run(
      s,
      {
        type: "RESOLVE_INCREASE",
        discrepancyId: s.pendingDiscrepancy!.id,
        approve: false,
        note: "mal conteo",
      },
      ADMIN,
    );
    expect(s.quantity).toBe(150);
    expect(s.pendingDiscrepancy).toBeNull();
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
    // Only the activity flag changes: a cancelled validation is work on the load (BR-45).
    expect({ ...d.state, version: before.version }).toEqual({ ...before, hasActivity: true });
  });
});

describe("quantity to zero (BR-23)", () => {
  it("requires a reason", () => {
    expectFail(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 0 }, CC, "INVALID_INPUT");
  });

  it("records the loss and leaves the load DEPLETED, not deleted", () => {
    const d = handleLoadCommand(
      newLoad(),
      { type: "CHANGE_QUANTITY", newQuantity: 0, reason: "todas rotas" },
      CC,
      testCtx(),
    );
    expect(d.events.map((e) => e.type)).toEqual(["QUANTITY_ADJUSTED", "LOAD_DEPLETED"]);
    expect(d.events[0].payload).toMatchObject({
      from: 150,
      to: 0,
      delta: -150,
      reason: "todas rotas",
    });
    expect(d.state.workflowState).toBe("DEPLETED");
    expect(d.state.quantity).toBe(0);
    expect(displayStatus(d.state)).toBe("DEPLETED");
    expect(nextRequirement(d.state)).toEqual({ kind: "NONE" });
  });

  it("a depleted load cannot continue, be held, nor reach the warehouse", () => {
    const s = run(newLoad(), { type: "CHANGE_QUANTITY", newQuantity: 0, reason: "x" }, CC);
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "LOAD_CLOSED", /vacía/);
    expectFail(s, { type: "CONFIRM_LOCATION" }, CC, "LOAD_CLOSED");
    expectFail(s, { type: "PLACE_HOLD", reason: "x" }, CC, "LOAD_CLOSED");
    expectFail(s, { type: "ENTER_WAREHOUSE" }, WH, "LOAD_CLOSED");
    for (const who of [CC, QA, FORK, RCV, WH, ADMIN]) expect(availableCommands(s, who)).toEqual([]);
  });
});

describe("BR-55: no Quality; the Cycle Counter confirms where the load is", () => {
  it("no step requires Quality; counting completes the step", () => {
    const s = newLoad();
    expect(s.steps.every((st) => !st.requiresQualitySeal)).toBe(true);
    expectFail(s, { type: "SEAL_QUALITY" }, QA, "FORBIDDEN");
    const done = run(s, { type: "CONFIRM_CYCLE" }, CC);
    expect(done.steps[0].status).toBe("COMPLETED");
  });

  it("the first step is confirmed by creating the load there; the next ones need confirmation", () => {
    let s = newLoad();
    expect(nextRequirement(s)).toEqual({ kind: "CYCLE_SEAL", step: "100 Inyección" });
    s = run(s, { type: "CONFIRM_CYCLE" }, CC);
    expect(nextRequirement(s)).toEqual({
      kind: "CONFIRM_LOCATION",
      step: "200 Granallado",
      moves: true,
    });
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "SEAL_DUPLICATE");
  });

  it("confirming the location moves the load to the next step and records the move", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    const d = handleLoadCommand(s, { type: "CONFIRM_LOCATION" }, CC, testCtx());
    expect(d.events).toEqual([
      {
        type: "PROCESS_MOVED",
        payload: expect.objectContaining({ from: "100 Inyección", to: "200 Granallado" }),
      },
    ]);
    s = d.state;
    expect(currentStep(s)).toMatchObject({ processCode: "200", status: "IN_PROCESS" });
    expect(currentStep(s)!.locationConfirmedAt).toBeInstanceOf(Date);
    expect(nextRequirement(s)).toEqual({ kind: "CYCLE_SEAL", step: "200 Granallado" });
  });

  it("a step reached without confirmation (rework, legacy) is confirmed in place before counting", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "CONFIRM_LOCATION" }, CC);
    s = { ...s, steps: s.steps.map((st) => ({ ...st, locationConfirmedAt: null })) };
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "LOCATION_UNCONFIRMED", /200 Granallado/);
    const d = handleLoadCommand(s, { type: "CONFIRM_LOCATION" }, CC, testCtx());
    expect(d.events[0]).toMatchObject({ type: "LOCATION_CONFIRMED" });
    expect(run(d.state, { type: "CONFIRM_CYCLE" }, CC).steps[1].status).toBe("COMPLETED");
  });

  it("counting the last step sends the load to its warehouse entry (no forklift move)", () => {
    let s = advanceToStep(newLoad(), "900");
    const d = handleLoadCommand(s, { type: "CONFIRM_CYCLE" }, CC, testCtx());
    expect(d.events.map((e) => e.type)).toEqual([
      "CYCLE_SEALED",
      "PROCESS_COMPLETED",
      "PRE_WAREHOUSE_ENTERED",
    ]);
    s = d.state;
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(nextRequirement(s)).toEqual({ kind: "WAREHOUSE_ENTRY" });
  });

  it("only the Cycle Counter confirms; the forklift no longer moves loads", () => {
    const s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    expectFail(s, { type: "CONFIRM_LOCATION" }, FORK, "FORBIDDEN");
    expectFail(s, { type: "MOVE" }, FORK, "FORBIDDEN");
    expect(availableCommands(s, FORK)).toEqual([]);
    expect(availableCommands(s, CC)).toEqual(
      expect.arrayContaining(["CONFIRM_LOCATION", "REPORT_MISPLACED"]),
    );
  });

  it("'no está aquí' blocks counting until an admin dismisses or relocates", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "REPORT_MISPLACED", reportedPosition: 3, note: "la vi en la CNC" }, CC);
    expect(s.openMisplacement).toMatchObject({
      expectedLabel: "200 Granallado",
      reportedLabel: "300 Maquinado",
    });
    expect(nextRequirement(s)).toEqual({
      kind: "MISPLACED",
      expected: "200 Granallado",
      reported: "300 Maquinado",
    });
    expectFail(s, { type: "CONFIRM_LOCATION" }, CC, "LOAD_MISPLACED");
    expectFail(s, { type: "DISMISS_MISPLACED", note: "ok" }, CC, "FORBIDDEN");
    const dismissed = run(s, { type: "DISMISS_MISPLACED", note: "Ya la regresaron" }, ADMIN);
    expect(dismissed.openMisplacement).toBeNull();
    expect(nextRequirement(dismissed)).toMatchObject({ kind: "CONFIRM_LOCATION" });
  });

  it("'no está aquí' needs a place, and not the same step", () => {
    const s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    expectFail(s, { type: "REPORT_MISPLACED" }, CC, "INVALID_INPUT");
    expectFail(s, { type: "REPORT_MISPLACED", reportedPosition: 2 }, CC, "INVALID_INPUT");
    const other = run(s, { type: "REPORT_MISPLACED", reportedPlace: "Patio" }, CC);
    expect(other.openMisplacement?.reportedLabel).toBe("Patio");
  });

  it("an admin relocation fills the skipped steps and resolves the report", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "REPORT_MISPLACED", reportedPosition: 4 }, CC);
    const { fill } = relocationPlan(s, 4);
    expect(fill.map((st) => st.processCode)).toEqual(["200", "300"]);
    // RELOCATE refuses while skipped steps are not filled; each fill is its own command.
    expectFail(s, { type: "RELOCATE", targetPosition: 4, note: "x" }, ADMIN, "INVALID_STATE");
    expectFail(s, { type: "FILL_STEP", stepId: fill[0].id }, CC, "FORBIDDEN");
    for (const st of fill) {
      const f = handleLoadCommand(s, { type: "FILL_STEP", stepId: st.id }, ADMIN, testCtx());
      expect(f.events.map((e) => e.type)).toEqual(["STEP_FILLED_BY_ADMIN"]);
      s = f.state;
    }
    const d = handleLoadCommand(
      s,
      { type: "RELOCATE", targetPosition: 4, note: "Se saltó granallado y maquinado" },
      ADMIN,
      testCtx(),
    );
    expect(d.events.map((e) => e.type)).toEqual(["LOAD_RELOCATED"]);
    s = d.state;
    expect(s.openMisplacement).toBeNull();
    expect(s.steps.map((st) => st.status)).toEqual([
      "COMPLETED",
      "COMPLETED",
      "COMPLETED",
      "IN_PROCESS",
    ]);
    expect(s.steps[1].seals.CYCLE).toMatchObject({ userId: ADMIN.userId, quantity: 150 });
    expect(nextRequirement(s)).toEqual({ kind: "CYCLE_SEAL", step: "900 Inspección final" });
  });

  it("an admin can place the load at the end of its route; never back to a finished step", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "CONFIRM_LOCATION" }, CC);
    expectFail(s, { type: "RELOCATE", targetPosition: 1, note: "x" }, ADMIN, "INVALID_INPUT");
    expectFail(s, { type: "RELOCATE", targetPosition: null, note: "x" }, CC, "FORBIDDEN");
    for (const st of relocationPlan(s, null).fill) {
      s = run(s, { type: "FILL_STEP", stepId: st.id }, ADMIN);
    }
    const end = run(s, { type: "RELOCATE", targetPosition: null, note: "Terminada" }, ADMIN);
    expect(end.inventoryState).toBe("PRE_WAREHOUSE");
    expect(end.steps.every((st) => st.status === "COMPLETED")).toBe(true);
  });
});

describe("roles (server-side authorization in the domain)", () => {
  it.each([
    [QA, { type: "CONFIRM_CYCLE" }],
    [FORK, { type: "CONFIRM_CYCLE" }],
    [ADMIN, { type: "CONFIRM_CYCLE" }],
    [CC, { type: "SEAL_QUALITY" }],
    [QA, { type: "SEAL_QUALITY" }],
    [CC, { type: "MOVE" }],
    [FORK, { type: "MOVE" }],
    [FORK, { type: "PLACE_HOLD", reason: "x" }],
    [QA, { type: "PLACE_HOLD", reason: "x" }],
    // Legacy RCV role (BR-44): keeps read access only.
    [RCV, { type: "ENTER_WAREHOUSE" }],
    [RCV, { type: "SEAL_QUALITY" }],
  ] as [Actor, LoadCommand][])("%o cannot %o", (who, cmd) => {
    expectFail(newLoad(), cmd, who, "FORBIDDEN");
  });
});

describe("HOLD (BR-06, BR-55: Cycle Counter and Admin)", () => {
  it.each([CC, ADMIN])("%o can place a hold directly and it blocks immediately", (who) => {
    const s = run(newLoad(), { type: "PLACE_HOLD", reason: "Porosidad", comment: "ver lote" }, who);
    expect(s.qualityState).toBe("HOLD");
    expect(s.openHolds[0]).toMatchObject({
      reason: "Porosidad",
      location: "100 Inyección",
      createdById: who.userId,
    });
    expectFail(s, { type: "CONFIRM_CYCLE" }, CC, "LOAD_ON_HOLD", /Porosidad/);
  });

  it("a held load cannot be confirmed at the next step", () => {
    let s = run(newLoad(), { type: "CONFIRM_CYCLE" }, CC);
    s = run(s, { type: "PLACE_HOLD", reason: "Golpe" }, CC);
    expectFail(s, { type: "CONFIRM_LOCATION" }, CC, "LOAD_ON_HOLD");
  });

  it("hold requires a reason", () => {
    expectFail(newLoad(), { type: "PLACE_HOLD", reason: "  " }, CC, "INVALID_INPUT");
  });

  it("CC and Admin release with a comment", () => {
    let s = run(newLoad(), { type: "PLACE_HOLD", reason: "Golpe" }, CC);
    const holdId = s.openHolds[0].id;
    expectFail(s, { type: "RELEASE_HOLD", holdId, comment: "" }, CC, "INVALID_INPUT");
    s = run(s, { type: "RELEASE_HOLD", holdId, comment: "Revisado, OK" }, CC);
    expect(s.qualityState).toBe("OK");
    expect(s.openHolds).toHaveLength(0);
    expect(availableCommands(s, CC)).toContain("CONFIRM_CYCLE");
  });

  it("two holds: releasing one keeps the load on hold", () => {
    let s = run(newLoad(), { type: "PLACE_HOLD", reason: "A" }, CC);
    s = run(s, { type: "PLACE_HOLD", reason: "B" }, ADMIN);
    s = run(s, { type: "RELEASE_HOLD", holdId: s.openHolds[0].id, comment: "ok" }, ADMIN);
    expect(s.qualityState).toBe("HOLD");
  });
});

describe("warehouse entry (RCV is on paper, BR-44)", () => {
  it("the route ends at the warehouse entry", () => {
    const s = completeRoute(newLoad());
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(s.workflowState).toBe("ROUTE_COMPLETED");
    expect(s.currentStepId).toBeNull();
    expect(nextRequirement(s)).toEqual({ kind: "WAREHOUSE_ENTRY" });
  });

  it("warehouse entry needs no digital RCV", () => {
    let s = completeRoute(newLoad());
    s = run(s, { type: "ENTER_WAREHOUSE" }, WH);
    expect(s.inventoryState).toBe("WAREHOUSE");
    expect(displayStatus(s)).toBe("COMPLETED");
    expectFail(s, { type: "ENTER_WAREHOUSE" }, WH, "INVALID_STATE");
  });

  it("there is no RCV command anymore", () => {
    const s = completeRoute(newLoad());
    expect(() =>
      handleLoadCommand(s, { type: "APPROVE_RCV" } as unknown as LoadCommand, WH, testCtx()),
    ).toThrow();
    expect(availableCommands(s, WH)).toEqual(["ENTER_WAREHOUSE", "RECORD_TICKET_PRINT"]);
  });

  it("warehouse before the end of the route fails", () => {
    expectFail(newLoad(), { type: "ENTER_WAREHOUSE" }, WH, "INVALID_STATE");
  });

  it("a short route reaches the warehouse with no Quality seal at all", () => {
    let s = completeRoute(newLoad(ROUTE_WITHOUT_900));
    s = run(s, { type: "ENTER_WAREHOUSE" }, WH);
    expect(s.inventoryState).toBe("WAREHOUSE");
    expect(s.steps.every((st) => !st.seals.QUALITY)).toBe(true);
  });

  it("a HOLD before the warehouse entry blocks it until CC/Admin release it", () => {
    let s = completeRoute(newLoad());
    s = run(s, { type: "PLACE_HOLD", reason: "Etiqueta dañada" }, CC);
    expectFail(s, { type: "ENTER_WAREHOUSE" }, WH, "LOAD_ON_HOLD");
    s = run(s, { type: "RELEASE_HOLD", holdId: s.openHolds[0].id, comment: "reetiquetada" }, ADMIN);
    s = run(s, { type: "ENTER_WAREHOUSE" }, WH);
    expect(s.inventoryState).toBe("WAREHOUSE");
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
    expect(availableCommands(s, QA)).toEqual([]); // BR-55: Quality has no action left
    expect(availableCommands(s, FORK)).toEqual([]);
  });
});
