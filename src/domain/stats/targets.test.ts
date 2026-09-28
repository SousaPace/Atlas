import { describe, expect, it } from "vitest";
import { DEFAULT_SHIFT_SCHEDULE as S } from "../shifts";
import { buckets } from "./filters";
import { attainment, targetFor, targetsForBuckets, type TargetRow } from "./targets";

const row = (r: Partial<TargetRow> & Pick<TargetRow, "quantity" | "effectiveFrom">): TargetRow => ({
  period: "DAY",
  productId: null,
  shiftName: null,
  processCode: null,
  ...r,
});
const ALL = { productId: null, shiftName: null, processCode: null };

const T: TargetRow[] = [
  row({ quantity: 2000, effectiveFrom: "2026-01-01" }),
  row({ quantity: 2400, effectiveFrom: "2026-09-24" }),
  row({ productId: "p1", quantity: 300, effectiveFrom: "2026-01-01" }),
  row({ period: "MONTH", quantity: 56000, effectiveFrom: "2026-01-01" }),
];

describe("targets per bucket (BR-33 / BR-40)", () => {
  it("uses the target in force on each day and skips days without shifts", () => {
    // 2026-09-26 Sat, 27 Sun, 28 Mon
    const b = buckets("2026-09-23", "2026-09-28", "dia");
    expect(targetsForBuckets(b, "dia", T, ALL, S).map((t) => t?.quantity ?? null)).toEqual([
      2000,
      2400,
      2400,
      2400,
      null,
      2400,
    ]);
  });

  it("never converts between periods and never prorates a general target down", () => {
    const days = buckets("2026-09-28", "2026-09-28", "dia");
    const q = (productId: string | null) => ({ ...ALL, productId });
    expect(targetsForBuckets(days, "dia", T, q("p1"), S)).toEqual([
      { quantity: 300, composite: false },
    ]);
    expect(targetsForBuckets(days, "dia", T, q("p2"), S)).toEqual([null]);
    const weeks = buckets("2026-09-01", "2026-09-30", "semana");
    expect(targetsForBuckets(weeks, "semana", T, ALL, S).every((t) => t === null)).toBe(true);
    expect(targetsForBuckets(buckets("2026-09-01", "2026-09-30", "mes"), "mes", T, ALL, S)).toEqual(
      [{ quantity: 56000, composite: false }],
    );
  });

  it("falls back to the sum of more specific targets, one level at a time", () => {
    const rows = [
      row({ productId: "p1", quantity: 300, effectiveFrom: "2026-01-01" }),
      row({ productId: "p2", quantity: 200, effectiveFrom: "2026-01-01" }),
      row({ shiftName: "Turno 1", quantity: 900, effectiveFrom: "2026-01-01" }),
      row({ productId: "p1", shiftName: "Turno 2", quantity: 50, effectiveFrom: "2026-01-01" }),
    ];
    const mon = "2026-09-28";
    // No global: per-PN targets are summed (per-PN × shift rows are a different level).
    expect(targetFor(rows, "DAY", mon, ALL, S)).toEqual({ quantity: 500, composite: true });
    // Shift 1 has its own plant target.
    expect(targetFor(rows, "DAY", mon, { ...ALL, shiftName: "Turno 1" }, S)).toEqual({
      quantity: 900,
      composite: false,
    });
    // Shift 2: only p1 has one → composite from the per-PN × shift level.
    expect(targetFor(rows, "DAY", mon, { ...ALL, shiftName: "Turno 2" }, S)).toEqual({
      quantity: 50,
      composite: true,
    });
    // p2 on shift 1: nothing specific; the plant shift target is NOT split among PNs.
    expect(
      targetFor(rows, "DAY", mon, { ...ALL, productId: "p2", shiftName: "Turno 1" }, S),
    ).toBeNull();
    // Saturday has no Turno 3.
    expect(
      targetFor(
        [row({ shiftName: "Turno 3", quantity: 10, effectiveFrom: "2026-01-01" })],
        "DAY",
        "2026-10-03",
        { ...ALL, shiftName: "Turno 3" },
        S,
      ),
    ).toBeNull();
  });

  it("process targets only answer process questions; a null quantity retires a series", () => {
    const rows = [
      row({ processCode: "300", quantity: 800, effectiveFrom: "2026-01-01" }),
      row({ processCode: "300", quantity: null, effectiveFrom: "2026-09-28" }),
    ];
    expect(targetFor(rows, "DAY", "2026-09-25", ALL, S)).toBeNull();
    expect(targetFor(rows, "DAY", "2026-09-25", { ...ALL, processCode: "300" }, S)).toEqual({
      quantity: 800,
      composite: false,
    });
    expect(targetFor(rows, "DAY", "2026-09-28", { ...ALL, processCode: "300" }, S)).toBeNull();
  });

  it("attainment only counts buckets that already started", () => {
    const rows = [
      { key: "2026-09-27", pieces: 0, target: null },
      { key: "2026-09-28", pieces: 1800, target: 2400 },
      { key: "2026-09-29", pieces: 0, target: 2400 },
    ];
    expect(attainment(rows, "2026-09-28")).toEqual({ produced: 1800, target: 2400, pct: 75 });
    expect(attainment([{ key: "2026-09-28", pieces: 5, target: null }], "2026-09-28")).toBeNull();
  });
});
