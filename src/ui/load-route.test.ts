import { describe, expect, it } from "vitest";
import { buildRouteModel, labelMode, neighbours } from "./load-route";

type Step = Parameters<typeof buildRouteModel>[0]["steps"][number];

const step = (position: number, code: string, status: string, extra: Partial<Step> = {}): Step => ({
  id: `s${position}`,
  position,
  label: `${code} Proceso ${position}`,
  processCode: code,
  processName: `Proceso ${position}`,
  locationConfirmedAt: null,
  kind: "NORMAL",
  isShip: code === "42SH000",
  status: status as Step["status"],
  isCurrent: status === "IN_PROCESS",
  requiresQualitySeal: false,
  targetMinutes: 60,
  arrivedAt: null,
  completedAt: null,
  seals: [],
  ...extra,
});

const detail = (
  steps: Step[],
  inventory = "PRODUCTION",
  entry: "PENDING" | "IN_PROCESS" | "COMPLETED" = "PENDING",
) =>
  ({
    steps,
    createdBy: "Ana",
    timeline: [],
    states: { workflow: "IN_PROCESS", quality: "OK", inventory, shipment: "NOT_SHIPPED" },
    stages: {
      warehouseEntry: { status: entry, arrivedAt: null, by: null, at: null },
      shipScan: null,
    },
  }) as unknown as Parameters<typeof buildRouteModel>[0];

const now = new Date("2026-12-16T12:00:00Z");

describe("admin route model", () => {
  it("puts the warehouse entry right before SHIP and counts only productive steps", () => {
    const m = buildRouteModel(
      detail([
        step(1, "42DC001", "COMPLETED"),
        step(2, "42TR001", "IN_PROCESS"),
        step(3, "42SH000", "PENDING"),
      ]),
      now,
    );
    expect(m.nodes.map((n) => n.type)).toEqual(["PROCESS", "PROCESS", "ENTRY", "SHIP"]);
    expect(m.progress).toEqual({ done: 1, total: 2, skipped: 0, percent: 50 });
    expect(m.focus).toBe("PROCESS");
    const { prev, next } = neighbours(m);
    expect(prev?.code).toBe("42DC001");
    expect(next?.type).toBe("ENTRY");
  });

  it("without SHIP the entry goes last; skipped steps leave the total", () => {
    const m = buildRouteModel(
      detail([
        step(1, "A", "COMPLETED"),
        step(2, "B", "SKIPPED"),
        step(3, "C", "IN_PROCESS", { kind: "REWORK" }),
      ]),
      now,
    );
    expect(m.nodes.at(-1)?.type).toBe("ENTRY");
    expect(m.progress).toEqual({ done: 1, total: 2, skipped: 1, percent: 50 });
    expect(m.nodes[2].rework).toBe(true);
  });

  it("after a rework the entry goes before the SHIP still ahead", () => {
    const m = buildRouteModel(
      detail([
        step(1, "A", "COMPLETED"),
        step(2, "42SH000", "SKIPPED"),
        step(3, "A", "IN_PROCESS", { kind: "REWORK" }),
        step(4, "42SH000", "PENDING", { kind: "REWORK" }),
      ]),
      now,
    );
    expect(m.nodes.map((n) => n.key)).toEqual(["p1", "p2", "p3", "entry", "p4"]);
  });

  it("focus follows the inventory state once the route is done", () => {
    const done = [step(1, "A", "COMPLETED"), step(2, "42SH000", "PENDING")];
    expect(buildRouteModel(detail(done, "PRE_WAREHOUSE", "IN_PROCESS"), now).focus).toBe(
      "WAREHOUSE_ENTRY",
    );
    const wh = buildRouteModel(detail(done, "WAREHOUSE", "COMPLETED"), now);
    expect(wh.focus).toBe("IN_WAREHOUSE");
    expect(neighbours(wh).next?.type).toBe("SHIP");
  });

  it("labels by sequence length: name, code, number", () => {
    expect([1, 5, 6, 8, 9, 16, 25].map(labelMode)).toEqual([
      "name",
      "name",
      "code",
      "code",
      "number",
      "number",
      "number",
    ]);
  });
});
