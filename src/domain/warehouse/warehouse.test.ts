import { describe, expect, it } from "vitest";
import { missingFields, suggestPlaces, type BoxData } from "./box";
import { misplaced, placeExists, warehouseLocations, zoneOf } from "./places";
import { validateBox, type BoxInput } from "./validate";

const box = (over: Partial<BoxData> = {}): BoxData => ({
  kind: "FG",
  partNumber: "PN-1",
  wipStepCode: null,
  wipStepSeq: null,
  rack: "G/H",
  side: "G",
  position: 1,
  pieces: 10,
  addedOn: "2026-12-01",
  shopOrder: null,
  shopOrderDate: null,
  ...over,
});

const input = (over: Partial<BoxInput> = {}): BoxInput => ({
  kind: "FG",
  partNumber: "PN-1",
  wipStep: "",
  rack: "G/H",
  side: "G",
  position: "3",
  pieces: "120",
  addedOn: "2026-12-10",
  shopOrder: "",
  shopOrderDate: "",
  copies: 1,
  ...over,
});
const ctx = { routeSteps: undefined, today: "2026-12-11", occupied: 0 };

describe("places and zones", () => {
  it("13 rack sides of 180 boxes, areas with no capacity, AD22 without zone", () => {
    const locs = warehouseLocations();
    const racks = locs.filter((l) => l.type === "RACK");
    expect(racks).toHaveLength(13);
    expect(racks.every((l) => l.capacity === 180)).toBe(true);
    const areas = locs.filter((l) => l.type === "AREA");
    expect(areas.map((a) => a.rack)).toEqual([
      "AD21",
      "AD22",
      "AD22 RECIBO",
      "AD22 FG",
      "AD22 EMBARQUE",
      "AD23",
      "AD24",
    ]);
    expect(areas.every((a) => a.capacity === null && a.positions === null)).toBe(true);
    expect(areas.find((a) => a.rack === "AD22")).toMatchObject({ zone: null, accepts: null });
  });

  it("A–E WIP, F–M FG; misplaced only warns", () => {
    expect(zoneOf("E/F", "E")?.id).toBe("RACK_WIP");
    expect(zoneOf("E/F", "F")?.id).toBe("RACK_FG");
    expect(misplaced({ kind: "WIP", rack: "E/F", side: "F" })).toBe("WIP en zona Racks · FG");
    expect(misplaced({ kind: "WIP", rack: "AD21", side: "AD21" })).toBe("WIP en zona Área 21 · FG");
    expect(misplaced({ kind: "WIP", rack: "AD22", side: "AD22" })).toBeNull();
    expect(misplaced({ kind: "FG", rack: "AD23", side: "AD23" })).toBeNull();
  });

  it("only places of the plan exist", () => {
    expect(placeExists("A/B", "B")).toBe(true);
    expect(placeExists("A/B", "C")).toBe(false);
    expect(placeExists("AD22 FG", "AD22 FG")).toBe(true);
    expect(placeExists("AD20", "AD20")).toBe(false);
  });
});

describe("missing fields (same labels as Argos)", () => {
  it("lists what is empty; shop order does not count", () => {
    expect(missingFields(box())).toEqual([]);
    expect(
      missingFields(
        box({ kind: "WIP", partNumber: null, position: null, pieces: null, addedOn: null }),
      ),
    ).toEqual(["número de pieza", "paso de WIP", "posición", "piezas por caja", "fecha añadida"]);
    expect(missingFields(box({ rack: "AD21", side: "AD21", position: null }))).toEqual([]);
  });
});

describe("validateBox", () => {
  it("accepts a full FG box and normalizes the shop order", () => {
    const r = validateBox(input({ shopOrder: "1234", shopOrderDate: "2026-12-09" }), ctx);
    expect("value" in r && r.value).toMatchObject({
      position: 3,
      pieces: 120,
      shopOrder: "4241234/1",
    });
  });

  it("only kind, rack and side are required", () => {
    const r = validateBox(input({ partNumber: "", position: "", pieces: "", addedOn: "" }), ctx);
    expect("value" in r).toBe(true);
    const bad = validateBox(input({ kind: "", rack: "Z", side: "" }), ctx);
    expect("errors" in bad && bad.errors).toEqual([
      "Elige si es WIP o FG.",
      "Elige el rack o el área.",
    ]);
  });

  it("rejects bad values", () => {
    const r = validateBox(
      input({
        position: "31",
        pieces: "0",
        addedOn: "2026-12-12",
        shopOrder: "12",
        copies: 101,
      }),
      ctx,
    );
    expect("errors" in r && r.errors).toHaveLength(5);
    const so = validateBox(input({ shopOrderDate: "2026-12-11", addedOn: "2026-12-10" }), ctx);
    expect("errors" in so && so.errors[0]).toMatch(/posterior/);
  });

  it("6 boxes per position", () => {
    const r = validateBox(input({ copies: 2 }), { ...ctx, occupied: 5 });
    expect("errors" in r && r.errors[0]).toBe("En G3 caben 6 cajas: ya hay 5, solo cabe 1 más.");
    expect("value" in validateBox(input({ copies: 1 }), { ...ctx, occupied: 5 })).toBe(true);
  });

  it("WIP step must be in the part's route; free text without route; ignored for FG", () => {
    const steps = [{ sequence: 3, processCode: "42TR000" }];
    const ok = validateBox(input({ kind: "WIP", rack: "A/B", side: "A", wipStep: "3" }), {
      ...ctx,
      routeSteps: steps,
    });
    expect("value" in ok && ok.value).toMatchObject({ wipStepCode: "42TR000", wipStepSeq: 3 });
    const bad = validateBox(input({ kind: "WIP", rack: "A/B", side: "A", wipStep: "9" }), {
      ...ctx,
      routeSteps: steps,
    });
    expect("errors" in bad).toBe(true);
    const free = validateBox(
      input({ kind: "WIP", rack: "A/B", side: "A", wipStep: "42SF000" }),
      ctx,
    );
    expect("value" in free && free.value.wipStepCode).toBe("42SF000");
    const fg = validateBox(input({ wipStep: "3" }), ctx);
    expect("value" in fg && fg.value.wipStepCode).toBeNull();
  });

  it("areas ignore the position", () => {
    const r = validateBox(input({ rack: "AD21", side: "AD21", position: "5" }), ctx);
    expect("value" in r && r.value.position).toBeNull();
  });
});

describe("suggestPlaces", () => {
  it("same part fullest first, then empty positions of the kind's zone", () => {
    const boxes = [
      ...Array.from({ length: 2 }, () => box({ side: "H", position: 4 })),
      ...Array.from({ length: 4 }, () => box({ side: "G", position: 9 })),
      ...Array.from({ length: 6 }, () => box({ side: "F", rack: "E/F", position: 2 })),
    ];
    const s = suggestPlaces("FG", "pn-1", boxes);
    expect(s.map((x) => `${x.side}${x.position}`)).toEqual(["G9", "H4", "F1"]);
    expect(suggestPlaces("WIP", null, [])[0]).toMatchObject({ side: "A", position: 1 });
  });
});
