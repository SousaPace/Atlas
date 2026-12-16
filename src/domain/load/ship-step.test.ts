import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { handleLoadCommand } from "./commands";
import { createLoad } from "./create";
import { currentStep, pendingShipSteps, type LoadSnapshot } from "./snapshot";
import { nextRequirement } from "./status";
import { CC, FORK, QA, WH, newLoad, run, step, testCtx } from "../testing/fixtures";

/** Real catalog shape: … → CNC → 42SH000 SHIP (FINISH) at routing_seq 900 (Quality flagged there). */
const ROUTE = [
  step(1, "42CM000", ""),
  step(2, "42TR000", ""),
  step(3, "42MC136", "CNC OKUMA500 HMC#136"),
  step(4, "42SH000", "SHIP (FINISH)", true, 900),
];

function ship(s: LoadSnapshot) {
  return handleLoadCommand(
    s,
    { type: "COMPLETE_SHIP", shipmentNumber: "SH-000009", dock: 2 },
    FORK,
    testCtx(),
  );
}

/** Runs every production step (CC, Quality where required, move) up to the warehouse. */
function toWarehouseEntry(s: LoadSnapshot): LoadSnapshot {
  let x = s;
  while (x.inventoryState === "PRODUCTION") {
    x = run(x, { type: "CONFIRM_CYCLE" }, CC);
    if (currentStep(x)!.requiresQualitySeal) x = run(x, { type: "SEAL_QUALITY" }, QA);
    x = run(x, { type: "MOVE" }, FORK);
  }
  return x;
}

describe("BR-54 SHIP is fulfilled at the dock, not in production", () => {
  it("Quality moves to the last production step; SHIP takes no seal", () => {
    const { frozenSteps } = createLoad(
      {
        sequence: 1,
        product: { id: "p", partNumber: "201-00724-001", active: true },
        shopOrderNumber: "SO-1",
        quantity: 100,
        route: { versionId: "rv", steps: ROUTE },
      },
      CC,
      testCtx(),
    );
    expect(frozenSteps.map((s) => [s.processCode, s.requiresQualitySeal])).toEqual([
      ["42CM000", false],
      ["42TR000", false],
      ["42MC136", true],
      ["42SH000", false],
    ]);
  });

  it("after the CNC the load goes to the warehouse entry, SHIP stays pending", () => {
    const s = toWarehouseEntry(newLoad(ROUTE));
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(s.currentStepId).toBeNull();
    expect(pendingShipSteps(s).map((st) => st.processCode)).toEqual(["42SH000"]);
    expect(nextRequirement(s)).toEqual({ kind: "WAREHOUSE_ENTRY" });
  });

  it("the floor says the CNC moves to Almacén, never to SHIP", () => {
    let s = newLoad(ROUTE);
    while (currentStep(s)!.processCode !== "42MC136") {
      s = run(run(s, { type: "CONFIRM_CYCLE" }, CC), { type: "MOVE" }, FORK);
    }
    s = run(run(s, { type: "CONFIRM_CYCLE" }, CC), { type: "SEAL_QUALITY" }, QA);
    expect(nextRequirement(s)).toEqual({ kind: "MOVE", to: "Almacén" });
  });

  it("the dock scan completes SHIP only for a load in the warehouse", () => {
    const pre = toWarehouseEntry(newLoad(ROUTE));
    expect(() => ship(pre)).toThrow(DomainError);
    const inWh = run(pre, { type: "ENTER_WAREHOUSE" }, WH);
    const d = ship(inWh);
    expect(d.events.map((e) => e.type)).toEqual(["SHIP_STEP_COMPLETED"]);
    expect(pendingShipSteps(d.state)).toHaveLength(0);
    expect(d.state.steps.at(-1)).toMatchObject({ status: "COMPLETED", arrivedAt: null });
    // Scanning again changes nothing.
    expect(ship(d.state).events).toEqual([]);
  });

  it("taking the box off the truck reopens SHIP", () => {
    const loaded = ship(
      run(toWarehouseEntry(newLoad(ROUTE)), { type: "ENTER_WAREHOUSE" }, WH),
    ).state;
    const d = handleLoadCommand(
      loaded,
      { type: "REOPEN_SHIP", shipmentNumber: "SH-000009", reason: "Se quitó del embarque" },
      WH,
      testCtx(),
    );
    expect(d.events.map((e) => e.type)).toEqual(["SHIP_STEP_REOPENED"]);
    expect(pendingShipSteps(d.state)).toHaveLength(1);
  });

  it("a route without 42SH000 keeps its own Quality flags and ends at the warehouse", () => {
    const s = toWarehouseEntry(newLoad());
    expect(s.inventoryState).toBe("PRE_WAREHOUSE");
    expect(s.steps.map((st) => st.requiresQualitySeal)).toEqual([false, false, false, true]);
  });
});
