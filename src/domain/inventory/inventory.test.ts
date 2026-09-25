import { describe, expect, it } from "vitest";
import { DomainError } from "../errors";
import { assertTransition, locationAccess, type Assignment } from "./access";
import {
  reconcile,
  summarize,
  linesOfLocation,
  type RCount,
  type RLocation,
  type RSnapshot,
} from "./reconcile";

const FG: RLocation = {
  campaignLocationId: "L-FG",
  code: "AD20",
  name: "ALMACÉN FG",
  processCodes: [],
  inventoryStates: ["WAREHOUSE"],
};
const INY: RLocation = {
  campaignLocationId: "L-INY",
  code: "DC01",
  name: "INYECTADO",
  processCodes: ["100"],
  inventoryStates: [],
};
const snap = (loadId: string, quantity: number, extra: Partial<RSnapshot> = {}): RSnapshot => ({
  loadId,
  code: `LOAD-${loadId}`,
  partNumber: "PN",
  quantity,
  loadVersion: 5,
  processCode: null,
  inventoryState: "WAREHOUSE",
  unitPrice: 2,
  ...extra,
});
let n = 0;
const count = (
  loadId: string | null,
  qty: number,
  loc = "L-FG",
  extra: Partial<RCount> = {},
): RCount => ({
  id: `c${++n}`,
  campaignLocationId: loc,
  loadId,
  scannedCode: loadId ? `LOAD-${loadId}` : "SIN TICKET",
  loadCode: loadId ? `LOAD-${loadId}` : null,
  partNumber: "PN",
  countedQty: qty,
  systemQtyAtCount: null,
  loadVersionAtCount: 5,
  countedById: "counter",
  countedAt: new Date(2026, 8, 30, 10, n),
  voided: false,
  ...extra,
});
const at = (loadId: string, lines: ReturnType<typeof reconcile>) =>
  lines.find((l) => l.loadId === loadId)!;

describe("access by temporary campaign assignment (not global role)", () => {
  const assignments: Assignment[] = [
    { campaignLocationId: "L-FG", userId: "ana", function: "COUNTER" },
    { campaignLocationId: "L-FG", userId: "ana", function: "AUDITOR" },
    { campaignLocationId: "L-FG", userId: "beto", function: "AUDITOR" },
    { campaignLocationId: "L-FG", userId: "caro", function: "VALIDATOR" },
    { campaignLocationId: "L-FG", userId: "dani", function: "RUNNER" },
  ];
  const acc = (
    userId: string,
    role: "QUALITY" | "ADMIN" | "FORKLIFT",
    status: "COUNTING" | "RECONCILING",
    hasCapturesHere = false,
  ) =>
    locationAccess({
      role,
      userId,
      status,
      campaignLocationId: "L-FG",
      assignments,
      hasCapturesHere,
    });

  it("a QUALITY user assigned as COUNTER counts; never sees system quantities of that location", () => {
    expect(acc("ana", "QUALITY", "COUNTING")).toMatchObject({
      canCount: true,
      canSeeSystem: false,
    });
  });

  it("a counter cannot audit their own location even if also assigned AUDITOR", () => {
    expect(acc("ana", "QUALITY", "RECONCILING")).toMatchObject({
      canResolve: false,
      canSeeSystem: false,
    });
  });

  it("capturing in a location also counts as participation (segregation)", () => {
    expect(acc("beto", "QUALITY", "RECONCILING", true)).toMatchObject({
      canResolve: false,
      canSeeSystem: false,
    });
    expect(acc("beto", "QUALITY", "RECONCILING")).toMatchObject({
      canResolve: true,
      canSeeSystem: true,
      canValidate: false,
    });
  });

  it("validator validates; runner sees nothing; admin supervises but does not resolve unless assigned", () => {
    expect(acc("caro", "FORKLIFT", "RECONCILING")).toMatchObject({
      canValidate: true,
      canResolve: false,
      canSeeSystem: true,
    });
    expect(acc("dani", "FORKLIFT", "RECONCILING")).toMatchObject({
      canSeeSystem: false,
      canCount: false,
      canResolve: false,
    });
    expect(acc("admin", "ADMIN", "RECONCILING")).toMatchObject({
      canSeeSystem: true,
      canResolve: false,
      canValidate: false,
    });
  });

  it("counting only while COUNTING", () => {
    expect(acc("ana", "QUALITY", "RECONCILING").canCount).toBe(false);
  });
});

describe("campaign lifecycle", () => {
  const loc = (validated = false, counterIds: string[] = []) => [
    { campaignLocationId: "L-FG", code: "AD20", validated, counterIds },
  ];
  it("forward only", () => {
    expect(() =>
      assertTransition({ from: "COUNTING", to: "DRAFT", locations: loc(), assignments: [] }),
    ).toThrow(DomainError);
    expect(() =>
      assertTransition({ from: "DRAFT", to: "RECONCILING", locations: loc(), assignments: [] }),
    ).toThrow(DomainError);
  });
  it("needs counters to open, independent auditor/validator to reconcile, validations to close", () => {
    expect(() =>
      assertTransition({ from: "DRAFT", to: "COUNTING", locations: loc(), assignments: [] }),
    ).toThrow(/falta Contador/);
    const a: Assignment[] = [
      { campaignLocationId: "L-FG", userId: "ana", function: "COUNTER" },
      { campaignLocationId: "L-FG", userId: "ana", function: "AUDITOR" },
      { campaignLocationId: "L-FG", userId: "caro", function: "VALIDATOR" },
    ];
    expect(() =>
      assertTransition({ from: "COUNTING", to: "RECONCILING", locations: loc(), assignments: a }),
    ).toThrow(/falta Auditor/);
    expect(() =>
      assertTransition({
        from: "RECONCILING",
        to: "CLOSED",
        locations: loc(false),
        assignments: a,
      }),
    ).toThrow(/sin validar/);
    expect(() =>
      assertTransition({ from: "RECONCILING", to: "CLOSED", locations: loc(true), assignments: a }),
    ).not.toThrow();
  });
});

describe("reconciliation", () => {
  it("match, shortage, overage and not counted (missing) against the cut-off", () => {
    const lines = reconcile({
      locations: [FG],
      snapshot: [snap("1", 500), snap("2", 100), snap("3", 50), snap("4", 80)],
      counts: [count("1", 500), count("2", 87), count("3", 60)],
      resolutions: [],
    });
    expect(lines.map((l) => [l.code, l.status, l.diff])).toEqual([
      ["LOAD-1", "MATCH", 0],
      ["LOAD-2", "SHORTAGE", -13],
      ["LOAD-3", "OVERAGE", 10],
      ["LOAD-4", "NOT_COUNTED", -80],
    ]);
    expect(at("2", lines).valueDiff).toBe(-26);
    const s = summarize(lines);
    expect(s).toMatchObject({
      match: 1,
      shortage: 1,
      overage: 1,
      notCounted: 1,
      accuracy: 25,
      netDiffPieces: -83,
    });
  });

  it("duplicates are kept, flagged by kind and never summed until an auditor decides", () => {
    const same = [count("1", 100), count("1", 100)];
    const other = [count("2", 40, "L-FG"), count("2", 40, "L-INY")];
    const lines = reconcile({
      locations: [FG, INY],
      snapshot: [snap("1", 100), snap("2", 40)],
      counts: [...same, ...other],
      resolutions: [],
    });
    expect(at("1", lines)).toMatchObject({
      status: "PENDING",
      countedQty: null,
      flags: ["DUPLICATE_SAME_LOCATION"],
    });
    expect(at("1", lines).counts).toHaveLength(2);
    expect(at("2", lines).flags).toEqual(
      expect.arrayContaining(["DUPLICATE_OTHER_LOCATION", "WRONG_LOCATION"]),
    );
    expect(at("2", lines).status).toBe("PENDING");

    const resolved = reconcile({
      locations: [FG, INY],
      snapshot: [snap("1", 100), snap("2", 40)],
      counts: [...same, ...other],
      resolutions: [
        {
          lineKey: "load:1",
          campaignLocationId: "L-FG",
          validCountId: same[0].id,
          physicalQty: 100,
          note: "doble escaneo",
          resolvedById: "beto",
          resolvedAt: new Date(2026, 9, 1),
        },
      ],
    });
    expect(at("1", resolved)).toMatchObject({ status: "MATCH", countedQty: 100, reviewed: true });
    expect(at("1", resolved).counts).toHaveLength(2); // both captures remain for audit
  });

  it("a new capture after a resolution reopens the review", () => {
    const c1 = count("1", 90);
    const lines = reconcile({
      locations: [FG],
      snapshot: [snap("1", 100)],
      counts: [c1, count("1", 95, "L-FG", { countedAt: new Date(2026, 9, 2) })],
      resolutions: [
        {
          lineKey: "load:1",
          campaignLocationId: "L-FG",
          validCountId: c1.id,
          physicalQty: 90,
          note: "x",
          resolvedById: "b",
          resolvedAt: new Date(2026, 9, 1),
        },
      ],
    });
    expect(at("1", lines)).toMatchObject({ reviewed: false, status: "PENDING" });
  });

  it("wrong location, moved during count, unregistered and inactive captures are flagged", () => {
    const lines = reconcile({
      locations: [FG, INY],
      snapshot: [snap("1", 10, { inventoryState: "PRODUCTION", processCode: "100" })],
      counts: [
        count("1", 10, "L-FG", { loadVersionAtCount: 6 }),
        count(null, 25, "L-FG", { scannedCode: "SIN TICKET" }),
        count("9", 5, "L-FG", { outsideSnapshot: "INACTIVE" }),
        count("8", 7, "L-INY", { outsideSnapshot: "CREATED_AFTER_CUTOFF" }),
      ],
      resolutions: [],
    });
    expect(at("1", lines).flags).toEqual(["WRONG_LOCATION", "MOVED_DURING_COUNT"]);
    expect(at("1", lines).expectedLocationIds).toEqual(["L-INY"]);
    const unreg = lines.filter((l) => l.status === "UNREGISTERED");
    expect(unreg.map((l) => l.flags[0]).sort()).toEqual([
      "CREATED_AFTER_CUTOFF",
      "INACTIVE_IN_ATLAS",
      "UNKNOWN_CODE",
    ]);
    expect(
      linesOfLocation(lines, "L-INY")
        .map((l) => l.code)
        .sort(),
    ).toEqual(["LOAD-1", "LOAD-8"]);
  });

  it("voided captures are ignored (but stay stored)", () => {
    const lines = reconcile({
      locations: [FG],
      snapshot: [snap("1", 10)],
      counts: [count("1", 99, "L-FG", { voided: true }), count("1", 10)],
      resolutions: [],
    });
    expect(at("1", lines)).toMatchObject({ status: "MATCH", flags: [] });
  });

  it("is deterministic (historical results can be recomputed)", () => {
    const input = {
      locations: [FG],
      snapshot: [snap("1", 10), snap("2", 5)],
      counts: [count("1", 9)],
      resolutions: [],
    };
    expect(reconcile(input)).toEqual(reconcile(input));
  });
});
