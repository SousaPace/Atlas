import { describe, expect, it } from "vitest";
import { BOX_ROWS, PART_ROWS, pageOf, planList } from "./tv-layout";

const at1080 = { unit: 1, rows: BOX_ROWS };

describe("adaptive TV list layout (BR-56)", () => {
  it("few boxes in a full-width panel: wide rows, one column", () => {
    expect(planList({ ...at1080, count: 2, width: 1860, height: 560 })).toMatchObject({
      density: "wide",
      shape: "line",
      columns: 1,
      pages: 1,
    });
  });

  it("more boxes spread into more columns before getting denser", () => {
    const p = planList({ ...at1080, count: 20, width: 1860, height: 560 });
    expect(p).toMatchObject({ density: "wide", pages: 1 });
    expect(p.columns).toBeGreaterThan(1);
    expect(p.columns * p.rowsPerColumn).toBeGreaterThanOrEqual(20);
  });

  it("narrow panels (5 shipments) stack each row on two lines", () => {
    const p = planList({ ...at1080, count: 6, width: 350, height: 560 });
    expect(p).toMatchObject({ shape: "stacked", columns: 1, pages: 1 });
  });

  it("gets denser only when needed, and shows everything while it fits", () => {
    const p = planList({ ...at1080, count: 50, width: 1860, height: 560 });
    expect(p.pages).toBe(1);
    expect(p.columns * p.rowsPerColumn).toBeGreaterThanOrEqual(50);
  });

  it("paginates as a last resort, with the densest layout, never truncating", () => {
    const p = planList({ ...at1080, count: 200, width: 350, height: 560 });
    expect(p.density).toBe("dense");
    expect(p.pages).toBeGreaterThan(1);
    const items = Array.from({ length: 200 }, (_, i) => i);
    const seen = Array.from({ length: p.pages }, (_, k) => pageOf(items, p, k)).flat();
    expect(seen).toEqual(items);
  });

  it("scales with the screen: 4K fits the same rows as 1080p", () => {
    const hd = planList({ ...at1080, count: 30, width: 930, height: 560 });
    const uhd = planList({ unit: 2, rows: BOX_ROWS, count: 30, width: 1860, height: 1120 });
    expect(uhd).toEqual(hd);
  });

  it("part-number panels use their own row sizes", () => {
    expect(
      planList({ unit: 1, rows: PART_ROWS, count: 12, width: 440, height: 200 }),
    ).toMatchObject({ pages: 1 });
  });
});
