import { describe, expect, it } from "vitest";
import { isLoadComplete, summarizeDay } from "@/application/queries/warehouse-day";
import { chunk, orderIncoming, paginateGroups, rowsThatFit } from "./tv-pages";

const g = (name: string, n: number, footerRows = 0) => ({
  group: name,
  items: Array.from({ length: n }, (_, i) => `${name}${i + 1}`),
  minRows: 3,
  footerRows,
});

/** Every item exactly once, in order. */
const flat = (pages: ReturnType<typeof paginateGroups<string, string>>) =>
  pages.flatMap((p) => p.flatMap((s) => s.items));

describe("rowsThatFit / chunk", () => {
  it("fits whole rows only, at least one", () => {
    expect(rowsThatFit(400, 40)).toBe(10);
    expect(rowsThatFit(399, 40)).toBe(9);
    expect(rowsThatFit(10, 40)).toBe(1);
  });
  it("chunks, always at least one page", () => {
    expect(chunk([], 5)).toEqual([[]]);
    expect(chunk([1, 2, 3, 4, 5, 6], 4)).toEqual([
      [1, 2, 3, 4],
      [5, 6],
    ]);
  });
});

describe("paginateGroups", () => {
  it("one page when everything fits; small groups take their minimum rows", () => {
    const pages = paginateGroups([g("A", 2), g("B", 6)], 15);
    expect(pages).toHaveLength(1);
    expect(pages[0].map((s) => s.rows)).toEqual([3, 6]);
  });

  it("moves a group that fits a page to the next one instead of splitting it", () => {
    const pages = paginateGroups([g("A", 8), g("B", 9)], 12);
    expect(pages).toHaveLength(2);
    expect(pages[1][0]).toMatchObject({ group: "B", first: true, last: true, from: 0 });
  });

  it("splits a group bigger than a page and repeats its identification on each part", () => {
    const pages = paginateGroups([g("A", 2), g("B", 30, 1)], 12);
    expect(flat(pages)).toEqual(["A1", "A2", ...Array.from({ length: 30 }, (_, i) => `B${i + 1}`)]);
    const parts = pages.flatMap((p) => p.filter((s) => s.group === "B"));
    expect(parts[0].first).toBe(true);
    expect(parts.at(-1)!.last).toBe(true);
    expect(parts.filter((s) => s.last)).toHaveLength(1);
    // no page overflows
    for (const p of pages) expect(p.reduce((a, s) => a + s.rows, 0)).toBeLessThanOrEqual(12);
  });

  it("keeps the footer with the last part even when only the footer does not fit", () => {
    const pages = paginateGroups([g("A", 12, 1)], 12);
    expect(pages).toHaveLength(2);
    expect(pages[1][0]).toMatchObject({ last: true, items: ["A12"], rows: 4 });
  });

  it("an empty group still takes its identification rows", () => {
    expect(paginateGroups([g("A", 0)], 10)[0][0]).toMatchObject({ rows: 3, items: [] });
  });

  it("no groups → one empty page", () => {
    expect(paginateGroups([], 10)).toEqual([[]]);
  });

  it("every item once across many shipments", () => {
    const groups = [g("A", 7, 1), g("B", 1), g("C", 25, 1), g("D", 4), g("E", 13)];
    const pages = paginateGroups(groups, 14);
    expect(flat(pages)).toEqual(groups.flatMap((x) => x.items));
    for (const p of pages) expect(p.reduce((a, s) => a + s.rows, 0)).toBeLessThanOrEqual(14);
  });
});

describe("orderIncoming", () => {
  it("ready first, then last step; grouped by part number with the run size on the first row", () => {
    const rows = orderIncoming([
      { loadCode: "L5", partNumber: "P2", stage: "LAST_STEP" },
      { loadCode: "L3", partNumber: "P1", stage: "READY" },
      { loadCode: "L1", partNumber: "P9", stage: "READY" },
      { loadCode: "L2", partNumber: "P1", stage: "READY" },
    ]);
    expect(rows.map((r) => [r.loadCode, r.runBoxes])).toEqual([
      ["L2", 2],
      ["L3", null],
      ["L1", 1],
      ["L5", 1],
    ]);
  });
});

describe("summarizeDay", () => {
  const day = { start: new Date("2026-12-17T06:00:00Z"), end: new Date("2026-12-18T06:00:00Z") };
  const at = (h: number) => new Date(Date.UTC(2026, 11, 17, h));
  const L = (loaded: boolean) => ({ loadedAt: loaded ? at(10) : null });

  it("pending, load complete and shipped are exclusive and add up to scheduled", () => {
    const s = summarizeDay(
      [
        { status: "DRAFT", windowStart: at(15), items: [] }, // no boxes yet → pending
        { status: "DRAFT", windowStart: at(16), items: [L(true), L(false)] }, // pending
        { status: "DRAFT", windowStart: at(17), items: [L(true), L(true)] }, // complete
        { status: "SHIPPED", windowStart: at(12), items: [L(true)] },
        { status: "CANCELLED", windowStart: at(13), items: [] },
        { status: "DRAFT", windowStart: new Date("2026-12-16T18:00:00Z"), items: [L(false)] },
        { status: "DRAFT", windowStart: new Date("2026-12-18T18:00:00Z"), items: [] },
      ],
      day,
    );
    expect(s).toEqual({ scheduled: 4, pending: 2, loadComplete: 1, shipped: 1, carriedOver: 1 });
    expect(s.pending + s.loadComplete + s.shipped).toBe(s.scheduled);
  });

  it("a shipment with no boxes is never complete", () => {
    expect(isLoadComplete([])).toBe(false);
    expect(isLoadComplete([{ loadedAt: "2026-12-17T10:00:00Z" }])).toBe(true);
  });
});
