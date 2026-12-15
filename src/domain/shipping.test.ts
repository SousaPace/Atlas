import { describe, expect, it } from "vitest";
import {
  SHIPPING_DOCKS,
  buildSchedule,
  contentBySoPn,
  currentDockShipment,
  rescheduleLate,
  scheduleParts,
  shipmentReadiness,
  windowPhase,
} from "./shipping";

const TZ = "America/Mexico_City";

describe("shipment schedule (BR-50)", () => {
  it("turns plant date + window into instants", () => {
    const s = buildSchedule({ dock: 2, date: "2026-12-16", start: "10:00", end: "11:00" }, TZ);
    expect(s.dock).toBe(2);
    expect(s.windowStart.toISOString()).toBe("2026-12-16T16:00:00.000Z");
    expect(s.windowEnd.toISOString()).toBe("2026-12-16T17:00:00.000Z");
  });

  it("rejects docks outside 1…4", () => {
    expect(SHIPPING_DOCKS).toBe(4);
    for (const dock of [0, 5, 1.5]) {
      expect(() =>
        buildSchedule({ dock, date: "2026-12-16", start: "10:00", end: "11:00" }, TZ),
      ).toThrow(/andén/);
    }
  });

  it("rejects a window that does not end after it starts, and bad dates/times", () => {
    expect(() =>
      buildSchedule({ dock: 1, date: "2026-12-16", start: "11:00", end: "10:00" }, TZ),
    ).toThrow(/terminar después/);
    expect(() =>
      buildSchedule({ dock: 1, date: "2026-12-16", start: "10:00", end: "10:00" }, TZ),
    ).toThrow(/terminar después/);
    expect(() =>
      buildSchedule({ dock: 1, date: "2026-02-30", start: "10:00", end: "11:00" }, TZ),
    ).toThrow(/no existe/);
    expect(() =>
      buildSchedule({ dock: 1, date: "2026-12-16", start: "25:00", end: "26:00" }, TZ),
    ).toThrow(/HH:MM/);
  });

  it("knows if now is before, inside or after the window", () => {
    const { windowStart, windowEnd } = buildSchedule(
      { dock: 1, date: "2026-12-16", start: "10:00", end: "11:00" },
      TZ,
    );
    const at = (iso: string) => windowPhase(new Date(iso), windowStart, windowEnd);
    expect(at("2026-12-16T15:59:00Z")).toBe("UPCOMING");
    expect(at("2026-12-16T16:30:00Z")).toBe("OPEN");
    expect(at("2026-12-16T17:00:00Z")).toBe("OPEN");
    expect(at("2026-12-16T17:01:00Z")).toBe("LATE");
  });

  it("shows a stored schedule back as plant date and times", () => {
    const input = { dock: 3, date: "2026-12-16", start: "10:00", end: "11:30" };
    expect(scheduleParts(buildSchedule(input, TZ), TZ)).toEqual(input);
    expect(scheduleParts({ dock: null, windowStart: null, windowEnd: null }, TZ)).toBeNull();
  });

  it("the dock works on the first draft that still has loads to put on the truck (BR-52)", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 16, h));
    const loaded = { loadedAt: at(9) };
    const pending = { loadedAt: null };
    const a = { id: "a", status: "DRAFT", windowStart: at(10), items: [loaded, loaded] };
    const b = { id: "b", status: "DRAFT", windowStart: at(12), items: [loaded, pending] };
    const c = { id: "c", status: "DRAFT", windowStart: at(14), items: [] };
    const shipped = { id: "s", status: "SHIPPED", windowStart: at(8), items: [pending] };
    expect(currentDockShipment([c, b, a, shipped])?.id).toBe("b");
    expect(currentDockShipment([a, c])?.id).toBe("c");
    expect(currentDockShipment([a])?.id).toBe("a"); // all loaded: stays until confirmed
    expect(currentDockShipment([shipped])).toBeNull();
    expect(currentDockShipment([])).toBeNull();
  });

  it("leaves only with every load scanned at the dock and the sheet printed (BR-52)", () => {
    const at = new Date();
    expect(shipmentReadiness([], at)).toMatchObject({ canShip: false, canPrint: false });
    expect(shipmentReadiness([{ loadedAt: at }, { loadedAt: null }], at)).toMatchObject({
      loaded: 1,
      total: 2,
      canPrint: false,
      canShip: false,
      blocker: "Faltan 1 de 2 cargas por escanear en el andén.",
    });
    expect(shipmentReadiness([{ loadedAt: at }], null)).toMatchObject({
      canPrint: true,
      canShip: false,
      blocker: "Falta imprimir la hoja de confirmación.",
    });
    expect(shipmentReadiness([{ loadedAt: at }], at)).toMatchObject({
      canShip: true,
      blocker: null,
    });
  });

  it("groups the content by SO + PN: one load is one box", () => {
    const at = new Date();
    expect(
      contentBySoPn([
        { shopOrder: "SO-2", partNumber: "PN-B", quantity: 50, loadedAt: null },
        { shopOrder: "SO-1", partNumber: "PN-A", quantity: 100, loadedAt: at },
        { shopOrder: "SO-1", partNumber: "PN-A", quantity: 100, loadedAt: null },
      ]),
    ).toEqual([
      { shopOrder: "SO-1", partNumber: "PN-A", boxes: 2, pieces: 200, loaded: 1 },
      { shopOrder: "SO-2", partNumber: "PN-B", boxes: 1, pieces: 50, loaded: 0 },
    ]);
  });

  describe("late shipments (BR-53)", () => {
    const h = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 16, hh, mm));
    const dayEnd = h(24);
    const sh = (id: string, s: number, e: number, loading = false) => ({
      id,
      windowStart: h(s),
      windowEnd: h(e),
      loading,
    });

    it("goes into the first gap as long as its window", () => {
      // now 12:00; late A (09–10); B 12–13, C 14–15 → gap 13–14 fits A (1 h)
      const moves = rescheduleLate(h(12), dayEnd, [
        sh("A", 9, 10),
        sh("B", 12, 13),
        sh("C", 14, 15),
      ]);
      expect(moves).toEqual([{ id: "A", windowStart: h(13), windowEnd: h(14) }]);
    });

    it("takes the free dock right now when nothing is planned", () => {
      expect(rescheduleLate(h(12, 2), dayEnd, [sh("A", 9, 10)])).toEqual([
        { id: "A", windowStart: h(12, 5), windowEnd: h(13, 5) },
      ]);
    });

    it("too-short gaps are skipped; without room today it goes to the end of the queue", () => {
      // late A (8–10, 2 h); B 12–13, C 13:30–23:30 → no 2 h gap before midnight → after C
      const moves = rescheduleLate(h(12), dayEnd, [
        sh("A", 8, 10),
        sh("B", 12, 13),
        { id: "C", windowStart: h(13, 30), windowEnd: h(23, 30), loading: false },
      ]);
      expect(moves).toEqual([{ id: "A", windowStart: h(23, 30), windowEnd: h(25, 30) }]);
    });

    it("keeps order among late ones and never moves one being loaded", () => {
      const moves = rescheduleLate(h(12), dayEnd, [
        sh("L2", 10, 11),
        sh("L1", 9, 10),
        sh("Loading", 8, 9, true), // holds 12–13
      ]);
      expect(moves).toEqual([
        { id: "L1", windowStart: h(13), windowEnd: h(14) },
        { id: "L2", windowStart: h(14), windowEnd: h(15) },
      ]);
    });

    it("on-time shipments do not move", () => {
      expect(rescheduleLate(h(12), dayEnd, [sh("A", 12, 13), sh("B", 15, 16)])).toEqual([]);
    });
  });
});
