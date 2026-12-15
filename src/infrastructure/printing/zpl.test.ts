import { describe, expect, it } from "vitest";
import { code128Bars } from "./barcode";
import { TICKET_MM } from "./ticket-layout";
import { buildTicketZpl, zplSafe } from "./zpl";

const t = {
  loadCode: "LOAD-000001",
  shopOrderNumber: "5001",
  partNumber: "PN-1001",
  printedBy: "José Pérez",
  printedAt: "2026-09-25 09:30",
};

/** Every ^GB bar: x, y (along the length), width across, height along. */
const bars = (z: string) =>
  [...z.matchAll(/\^FO(\d+),(\d+)\^GB(\d+),(\d+),\d+\^FS/g)].map((m) => m.slice(1).map(Number));

describe("ticket ZPL", () => {
  it("is a 100 mm wide × 150 mm long label at 203 dpi", () => {
    const z = buildTicketZpl(t);
    expect(z.startsWith("^XA")).toBe(true);
    expect(z.trim().endsWith("^XZ")).toBe(true);
    expect(z).toContain("^PW800");
    expect(z).toContain("^LL1200");
    expect(z).toContain("^CI28");
  });

  it("scales to 300 dpi", () => {
    const z = buildTicketZpl(t, { dpi: 300 });
    expect(z).toContain("^PW1200");
    expect(z).toContain("^LL1800");
  });

  it("all text is rotated to read along the length", () => {
    const z = buildTicketZpl(t);
    const fonts = z.match(/\^A0./g)!;
    expect(fonts).toHaveLength(3);
    expect(new Set(fonts)).toEqual(new Set(["^A0R"]));
  });

  it("prints only SO, PN, load id and the barcode: no QR, no printer, never quantity", () => {
    const z = buildTicketZpl(t);
    expect(z).toContain("^FDSO 5001^FS");
    expect(z).toContain("^FDPN PN-1001^FS");
    expect(z).toContain("^FDLOAD-000001^FS");
    expect(z.match(/\^FD/g)).toHaveLength(3);
    expect(z).not.toMatch(/\^GFA|\^BQ|Impreso|José/);
    expect(z).not.toMatch(/cantidad|piezas|qty/i);
  });

  it("the barcode is the bars of the load code, large, and the same as the preview's", () => {
    const z = buildTicketZpl(t);
    const b = bars(z);
    const plan = code128Bars("LOAD-000001", 1200);
    expect(b.map(([, y, , h]) => ({ at: y, width: h }))).toEqual(plan.bars);
    // 56 mm tall across the label, module >= 6 dots (0.75 mm), > 100 mm long
    expect(new Set(b.map(([x, , w]) => `${x},${w}`))).toEqual(
      new Set([`${800 - (TICKET_MM.barcode.top + TICKET_MM.barcode.height) * 8},448`]),
    );
    expect(plan.moduleDots).toBeGreaterThanOrEqual(6);
    expect(plan.end - plan.start).toBeGreaterThan(100 * 8);
  });

  it("the longest catalog PN prints at full size; a longer one shrinks instead of being cut", () => {
    const pnLine = (partNumber: string) =>
      /\^FO(\d+),0\^A0R,(\d+),\d+[^\n]*\^FDPN /.exec(buildTicketZpl({ ...t, partNumber }))!;
    const full = pnLine("201-00724-011-M2");
    expect(Number(full[2])).toBe(108); // 13.5 mm
    const long = pnLine("201-00724-011-M2-EXTRA-LARGO");
    expect(Number(long[2])).toBeLessThan(108 * 0.7);
    // still centered on the PN band
    expect(Number(long[1]) + Number(long[2]) / 2).toBeCloseTo(Number(full[1]) + 108 / 2, -1);
  });

  it("does not repeat the SO prefix", () => {
    expect(buildTicketZpl({ ...t, shopOrderNumber: "SO-240101" })).toContain("^FDSO-240101^FS");
  });

  it("keeps Code 128 quiet zones (>= 10 modules each side), also for long derived codes", () => {
    for (const loadCode of [
      "LOAD-000001",
      "LOAD-000001-R1",
      "RETURN-LOAD-000001-R1",
      "RETURN-LOAD-000001-R1-R2",
    ]) {
      const p = code128Bars(loadCode, 1200);
      expect(p.start).toBeGreaterThanOrEqual(10 * p.moduleDots);
      expect(1200 - p.end).toBeGreaterThanOrEqual(10 * p.moduleDots);
      const b = bars(buildTicketZpl({ ...t, loadCode }));
      expect(b[0][1]).toBe(p.start);
    }
  });

  it("neutralizes ZPL injection in user data", () => {
    expect(zplSafe("5001^XZ^XA~JR")).toBe("5001 XZ XA JR");
    const z = buildTicketZpl({ ...t, shopOrderNumber: "1^XZ" });
    expect(z.match(/\^XZ/g)).toHaveLength(1);
  });
});
