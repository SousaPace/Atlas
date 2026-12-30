import { describe, expect, it } from "vitest";
import { paginate } from "./pager";

const items = Array.from({ length: 45 }, (_, i) => i + 1);

describe("paginate", () => {
  it("cuts 20 per page and reports the total", () => {
    const p = paginate(items, "1");
    expect(p).toMatchObject({ page: 1, pages: 3, total: 45 });
    expect(p.rows).toEqual(items.slice(0, 20));
    expect(paginate(items, "3").rows).toEqual([41, 42, 43, 44, 45]);
  });

  it("falls back to a valid page on missing, invalid or out-of-range input", () => {
    expect(paginate(items, undefined).page).toBe(1);
    expect(paginate(items, "abc").page).toBe(1);
    expect(paginate(items, "0").page).toBe(1);
    expect(paginate(items, "99").page).toBe(3);
    expect(paginate(items, ["2"]).page).toBe(1);
  });

  it("an empty list is one empty page", () => {
    expect(paginate([], "4")).toEqual({ page: 1, pages: 1, total: 0, rows: [] });
  });
});
