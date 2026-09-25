import { describe, expect, it } from "vitest";
import { buildTicketZpl, zplSafe } from "./zpl";

const t = {
  loadCode: "LOAD-000001",
  shopOrderNumber: "5001",
  partNumber: "PN-1001",
  printedBy: "José Pérez",
  printedAt: "2026-09-25 09:30",
};

describe("ticket ZPL", () => {
  it("is a portrait 100×150 mm label at 203 dpi", () => {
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

  it("QR is a large bitmap (> 60 mm) and Code 128 encodes only the load code", () => {
    const z = buildTicketZpl(t);
    const gfa = /\^GFA,(\d+),\d+,(\d+),/.exec(z)!;
    const bytesPerRow = Number(gfa[2]);
    const rows = Number(gfa[1]) / bytesPerRow;
    expect(rows).toBeGreaterThanOrEqual(60 * 8);
    expect(z).toMatch(/\^BCN,240,N,N,N,A\^FDLOAD-000001\^FS/);
  });

  it("shows SO, PN, load id and printer; never quantity", () => {
    const z = buildTicketZpl(t);
    expect(z).toContain("^FDSO 5001^FS");
    expect(z).toContain("^FDPN PN-1001^FS");
    expect(z).toContain("^FDImpreso por José Pérez · 2026-09-25 09:30^FS");
    expect(z).not.toMatch(/cantidad|piezas|qty/i);
  });

  it("does not repeat the SO prefix", () => {
    expect(buildTicketZpl({ ...t, shopOrderNumber: "SO-240101" })).toContain("^FDSO-240101^FS");
  });

  it("keeps Code 128 quiet zones (>= 10 modules each side on 100 mm stock)", () => {
    const z = buildTicketZpl(t);
    const [, x, bw] = /\^FO(\d+),\d+\^BY(\d+)/.exec(z)!.map(Number);
    expect(x).toBeGreaterThanOrEqual(10 * bw);
  });

  it("long derived codes still keep quiet zones", () => {
    for (const loadCode of [
      "LOAD-000001-R1",
      "RETURN-LOAD-000001-R1",
      "RETURN-LOAD-000001-R1-R2",
    ]) {
      const z = buildTicketZpl({ ...t, loadCode });
      const [, x, bw] = /\^FO(\d+),\d+\^BY(\d+)/.exec(z)!.map(Number);
      const modules = 11 * loadCode.length + 35;
      expect(x).toBeGreaterThanOrEqual(10 * bw);
      expect(x + modules * bw + 10 * bw).toBeLessThanOrEqual(800);
      expect(z).toContain(`^FD${loadCode}^FS`);
    }
  });

  it("neutralizes ZPL injection in user data", () => {
    expect(zplSafe("5001^XZ^XA~JR")).toBe("5001 XZ XA JR");
    const z = buildTicketZpl({ ...t, shopOrderNumber: "1^XZ" });
    expect(z.match(/\^XZ/g)).toHaveLength(1);
  });
});
