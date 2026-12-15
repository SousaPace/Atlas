import { describe, expect, it } from "vitest";
import { wipReadiness, type RouteStepRef } from "./readiness";

const route: RouteStepRef[] = [
  { sequence: 30, processCode: "42SF000", department: 120 },
  { sequence: 10, processCode: "42H0650", department: null },
  { sequence: 20, processCode: "42TR000", department: null },
  { sequence: 40, processCode: "42CN150", department: 101 },
  { sequence: 50, processCode: "42SH000", department: 200 },
];

describe("WIP readiness (BR-51)", () => {
  it("takes the next step after where the box stopped, in route order", () => {
    expect(wipReadiness(route, 20)).toEqual({ readiness: "ACABADO", next: route[0] });
    expect(wipReadiness(route, 30)).toEqual({ readiness: "MAQUINADO", next: route[3] });
  });

  it("department 100 is machining too", () => {
    expect(
      wipReadiness([{ sequence: 20, processCode: "42RB117", department: 100 }], 10).readiness,
    ).toBe("MAQUINADO");
  });

  it("other departments, or no next step, are OTRO", () => {
    expect(wipReadiness(route, 40)).toEqual({ readiness: "OTRO", next: route[4] });
    expect(wipReadiness(route, 50)).toEqual({ readiness: "OTRO", next: null });
  });

  it("no route or no recorded step is a data gap, never guessed", () => {
    expect(wipReadiness(null, 20).readiness).toBe("SIN_DATO");
    expect(wipReadiness([], 20).readiness).toBe("SIN_DATO");
    expect(wipReadiness(route, null).readiness).toBe("SIN_DATO");
  });
});
