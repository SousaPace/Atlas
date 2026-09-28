import { describe, expect, it } from "vitest";
import { DEFAULT_SHIFT_SCHEDULE as S, shiftInstancesBetween, zonedTimeToUtc } from "../shifts";
import { buckets, filtersToQuery, parseStatsFilters, periodBounds } from "./filters";

const TODAY = "2026-09-28"; // Monday

describe("stats filters", () => {
  it("defaults to this month, daily grain, production tab", () => {
    const f = parseStatsFilters({}, TODAY);
    expect(f).toMatchObject({
      preset: "mes",
      fromDate: "2026-09-01",
      toDate: "2026-09-30",
      grain: "dia",
      tab: "produccion",
      pn: null,
      notices: [],
    });
  });

  it("quick presets", () => {
    expect(parseStatsFilters({ r: "hoy" }, TODAY)).toMatchObject({
      fromDate: TODAY,
      toDate: TODAY,
    });
    expect(parseStatsFilters({ r: "7d" }, TODAY)).toMatchObject({
      fromDate: "2026-09-22",
      toDate: TODAY,
    });
    expect(parseStatsFilters({ r: "mes-anterior" }, "2026-03-15")).toMatchObject({
      fromDate: "2026-02-01",
      toDate: "2026-02-28",
    });
    expect(parseStatsFilters({ r: "mes-anterior" }, "2026-01-10")).toMatchObject({
      fromDate: "2025-12-01",
      toDate: "2025-12-31",
    });
  });

  it("custom range: swapped dates are ordered; invalid falls back with a notice", () => {
    expect(
      parseStatsFilters({ r: "rango", desde: "2026-09-10", hasta: "2026-09-02" }, TODAY),
    ).toMatchObject({ preset: "rango", fromDate: "2026-09-02", toDate: "2026-09-10" });
    const bad = parseStatsFilters({ r: "rango", desde: "2026-02-30", hasta: "2026-03-01" }, TODAY);
    expect(bad.preset).toBe("mes");
    expect(bad.notices).toHaveLength(1);
  });

  it("long ranges are capped and grouped by week", () => {
    const f = parseStatsFilters({ r: "rango", desde: "2024-01-01", hasta: "2026-09-28" }, TODAY);
    expect(f.fromDate).toBe("2025-09-28");
    expect(f.grain).toBe("semana");
    const forced = parseStatsFilters(
      { r: "rango", desde: "2026-01-01", hasta: "2026-09-28", g: "dia" },
      TODAY,
    );
    expect(forced.grain).toBe("semana");
    expect(forced.notices.join()).toMatch(/semana/);
  });

  it("filters combine and round-trip through the query string", () => {
    const f = parseStatsFilters(
      { r: "mes", pn: "cbl-500-300-s00", proc: "300", turno: "Turno 2", tab: "perdidas" },
      TODAY,
    );
    expect(f).toMatchObject({ pn: "CBL-500-300-S00", process: "300", shift: "Turno 2" });
    const again = parseStatsFilters(
      Object.fromEntries(new URLSearchParams(filtersToQuery(f))),
      TODAY,
    );
    expect(again).toEqual(f);
  });

  it("period bounds are plant midnights, end exclusive", () => {
    const { from, to } = periodBounds({ fromDate: "2026-09-01", toDate: "2026-09-30" }, S.timeZone);
    expect(from.toISOString()).toBe("2026-09-01T06:00:00.000Z");
    expect(to.toISOString()).toBe("2026-10-01T06:00:00.000Z");
  });
});

describe("buckets", () => {
  it("daily buckets cover every day, even empty ones", () => {
    const b = buckets("2026-09-27", "2026-09-29", "dia");
    expect(b.map((x) => x.key)).toEqual(["2026-09-27", "2026-09-28", "2026-09-29"]);
    expect(b[0].label).toBe("27 sep");
  });

  it("weeks start on Monday and are clipped to the range", () => {
    const b = buckets("2026-09-02", "2026-09-15", "semana");
    expect(b.map((x) => [x.key, x.fromDate, x.toDate, x.partial])).toEqual([
      ["2026-08-31", "2026-09-02", "2026-09-06", true],
      ["2026-09-07", "2026-09-07", "2026-09-13", false],
      ["2026-09-14", "2026-09-14", "2026-09-15", true],
    ]);
  });

  it("months", () => {
    const b = buckets("2026-01-15", "2026-03-31", "mes");
    expect(b.map((x) => x.label)).toEqual(["ene 2026", "feb 2026", "mar 2026"]);
    expect(b[0].partial).toBe(true);
    expect(b[2].partial).toBe(false);
  });
});

describe("shiftInstancesBetween", () => {
  const mx = (y: number, m: number, d: number, hh: number, mm = 0) =>
    zonedTimeToUtc(y, m, d, hh, mm, S.timeZone);

  it("lists every shift that overlaps the range, including the one crossing midnight", () => {
    // Monday 00:00–07:30 has no shift (Sunday has none); Monday's T3 runs into Tuesday.
    const monday = shiftInstancesBetween(mx(2026, 9, 28, 0), mx(2026, 9, 29, 0), S);
    expect(monday.map((s) => s.name)).toEqual(["Turno 1", "Turno 2", "Turno 3"]);
    const tuesday = shiftInstancesBetween(mx(2026, 9, 29, 0), mx(2026, 9, 30, 0), S);
    expect(tuesday.map((s) => s.name)).toEqual(["Turno 3", "Turno 1", "Turno 2", "Turno 3"]);
    expect(tuesday[0]).toEqual({
      name: "Turno 3",
      start: mx(2026, 9, 28, 23, 30),
      end: mx(2026, 9, 29, 7, 30),
    });
  });

  it("Sunday has no shifts", () => {
    const list = shiftInstancesBetween(mx(2026, 9, 27, 0), mx(2026, 9, 28, 0), S);
    expect(list).toEqual([]);
  });
});
