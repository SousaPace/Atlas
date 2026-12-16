import { describe, expect, it } from "vitest";
import { describeEvent } from "./event-text";

describe("describeEvent", () => {
  it("moves show origin → destination (BR-22)", () => {
    expect(describeEvent("PROCESS_MOVED", { from: "100 Inyección", to: "200 Granallado" })).toEqual(
      {
        title: "Movida a siguiente proceso",
        detail: "100 Inyección → 200 Granallado",
      },
    );
  });

  it("older move payloads without labels still render", () => {
    expect(
      describeEvent("PROCESS_MOVED", { fromProcessCode: "100", toProcessCode: "200" }).detail,
    ).toBe("100 → 200");
  });

  it("pre-BR-22 warehouse events show the implied destination", () => {
    expect(describeEvent("PRE_WAREHOUSE_ENTERED", { fromProcessCode: "900" }).detail).toBe(
      "900 → Almacén (por confirmar entrada)",
    );
    expect(describeEvent("WAREHOUSE_ENTERED", {}).detail).toBe("Almacén confirmó que llegó");
  });

  it("BR-54: recorded 'Pre-almacén' payloads read as the warehouse entry step", () => {
    expect(
      describeEvent("PRE_WAREHOUSE_ENTERED", { from: "42MC136 CNC", to: "Pre-almacén" }).detail,
    ).toBe("42MC136 CNC → Almacén (por confirmar entrada)");
  });

  it("quantity adjustments show before → after and delta", () => {
    expect(
      describeEvent("QUANTITY_ADJUSTED", {
        from: 150,
        to: 142,
        delta: -8,
        cause: "DECREASE_BY_CC",
        processCode: "300",
        reason: "golpe",
      }).detail,
    ).toBe("150 → 142 (-8) · conteo CC · proceso 300 · golpe");
  });

  it("unknown types and broken payloads never crash", () => {
    expect(describeEvent("FUTURE_EVENT", {})).toEqual({ title: "FUTURE_EVENT", detail: "" });
    expect(describeEvent("LOAD_CREATED", null).detail).toBe("");
  });
});
