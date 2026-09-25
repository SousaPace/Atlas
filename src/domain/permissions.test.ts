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

  it("undecided business rules grant nobody", () => {
    expect(PERMISSIONS["load.link"]).toEqual([]);
    expect(() => assertCan("ADMIN", "load.link")).toThrow(/todavía no tiene un rol/);
  });

  it("increase approval is ADMIN-only in V1 (BR-17)", () => {
    expect(PERMISSIONS["quantity.resolveIncrease"]).toEqual(["ADMIN"]);
  });

  it("error message names the allowed roles", () => {
    expect(() => assertCan("FORKLIFT", "quality.seal")).toThrow(/Solo puede hacerlo: Calidad/);
  });
});
