import { describe, expect, it } from "vitest";
import { PERMISSIONS, assertCan, can } from "./permissions";
import { ROLES } from "./states";

describe("permission matrix", () => {
  it("only references known roles", () => {
    for (const roles of Object.values(PERMISSIONS)) {
      for (const r of roles) expect(ROLES).toContain(r);
    }
  });

  it("config and admin views are ADMIN-only", () => {
    for (const r of ROLES) {
      expect(can(r, "config.manage")).toBe(r === "ADMIN");
      expect(can(r, "admin.view")).toBe(r === "ADMIN");
    }
  });

  it("phase 5 roles (BR-20, BR-13, BR-14, BR-11)", () => {
    expect(PERMISSIONS["load.link"]).toEqual(["FORKLIFT"]);
    expect(PERMISSIONS["rework.start"]).toEqual(["QUALITY", "ADMIN"]);
    expect(PERMISSIONS["scrap.record"]).not.toContain("CYCLE_COUNTER");
    expect(PERMISSIONS["shipment.manage"]).toEqual(["WAREHOUSE", "ADMIN"]);
    expect(PERMISSIONS["return.register"]).toEqual(["QUALITY"]);
    expect(PERMISSIONS["pn.correct"]).toEqual(["ADMIN"]);
    expect(() => assertCan("CYCLE_COUNTER", "rework.start")).toThrow(
      /Solo puede hacerlo: Calidad, Administrador/,
    );
  });

  it("increase approval is ADMIN-only in V1 (BR-17)", () => {
    expect(PERMISSIONS["quantity.resolveIncrease"]).toEqual(["ADMIN"]);
  });

  it("error message names the allowed roles", () => {
    expect(() => assertCan("FORKLIFT", "quality.seal")).toThrow(/Solo puede hacerlo: Calidad/);
  });
});
