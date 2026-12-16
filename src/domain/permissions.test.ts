import { describe, expect, it } from "vitest";
import { PERMISSIONS, assertCan, can, hasAdminAuthority, isReadOnlyRole } from "./permissions";
import { ROLES } from "./states";

describe("permission matrix", () => {
  it("only references known roles", () => {
    for (const roles of Object.values(PERMISSIONS)) {
      for (const r of roles) expect(ROLES).toContain(r);
    }
  });

  it("config is ADMIN/SUPERADMIN-only; admin views also for the read-only admin", () => {
    for (const r of ROLES) {
      const admin = r === "ADMIN" || r === "SUPERADMIN";
      expect(can(r, "config.manage")).toBe(admin);
      expect(can(r, "admin.view")).toBe(admin || r === "ADMIN_READONLY");
      expect(can(r, "stats.view")).toBe(admin || r === "ADMIN_READONLY");
    }
  });

  it("SUPERADMIN can do everything, everywhere (owner, 2026-12-08)", () => {
    for (const a of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) {
      expect(can("SUPERADMIN", a)).toBe(true);
    }
    expect(hasAdminAuthority("SUPERADMIN")).toBe(true);
    expect(hasAdminAuthority("ADMIN")).toBe(true);
    expect(hasAdminAuthority("ADMIN_READONLY")).toBe(false);
  });

  it("the read-only admin can only look: it is in no action list", () => {
    const allowed = Object.entries(PERMISSIONS)
      .filter(([, roles]) => (roles as readonly string[]).includes("ADMIN_READONLY"))
      .map(([a]) => a);
    expect(allowed.sort()).toEqual([
      "admin.view",
      "load.view",
      "stats.view",
      "warehouse.boxes.view",
    ]);
    expect(isReadOnlyRole("ADMIN_READONLY")).toBe(true);
    expect(isReadOnlyRole("ADMIN")).toBe(false);
  });

  it("phase 5 roles (BR-20, BR-13, BR-14, BR-11)", () => {
    expect(PERMISSIONS["load.link"]).toEqual(["FORKLIFT", "SUPERADMIN"]);
    expect(PERMISSIONS["rework.start"]).toEqual(["ADMIN", "SUPERADMIN"]); // BR-55
    expect(PERMISSIONS["scrap.record"]).not.toContain("CYCLE_COUNTER");
    expect(PERMISSIONS["shipment.manage"]).toEqual(["WAREHOUSE", "ADMIN", "SUPERADMIN"]);
    expect(PERMISSIONS["return.register"]).toEqual(["WAREHOUSE", "ADMIN", "SUPERADMIN"]); // BR-55
    expect(PERMISSIONS["pn.correct"]).toEqual(["ADMIN", "SUPERADMIN"]);
    expect(() => assertCan("CYCLE_COUNTER", "rework.start")).toThrow(
      /Solo puede hacerlo: Administrador, /,
    );
  });

  it("increase approval is ADMIN-only in V1 (BR-17), plus SUPERADMIN", () => {
    expect(PERMISSIONS["quantity.resolveIncrease"]).toEqual(["ADMIN", "SUPERADMIN"]);
  });

  it("error message names the allowed roles", () => {
    expect(() => assertCan("FORKLIFT", "location.confirm")).toThrow(
      /Solo puede hacerlo: Cycle Counter, Superadmin/,
    );
  });

  it("BR-55: Quality has no action left; HOLD is CC + Admin; the forklift no longer moves loads", () => {
    for (const [action, roles] of Object.entries(PERMISSIONS)) {
      expect(roles as readonly string[], action).not.toContain("QUALITY");
    }
    expect(PERMISSIONS["hold.place"]).toEqual(["CYCLE_COUNTER", "ADMIN", "SUPERADMIN"]);
    expect(PERMISSIONS["hold.release"]).toEqual(["CYCLE_COUNTER", "ADMIN", "SUPERADMIN"]);
    expect(PERMISSIONS["load.move"]).toEqual(["SUPERADMIN"]);
    expect(PERMISSIONS["return.disposition"]).toEqual(["WAREHOUSE", "ADMIN", "SUPERADMIN"]);
  });
});
