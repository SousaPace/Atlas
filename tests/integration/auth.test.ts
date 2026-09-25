import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/infrastructure/auth/password";
import { login, logout, validateSession } from "@/infrastructure/auth/sessions";
import { zonedTimeToUtc } from "@/domain/shifts";
import { resetDb, testDb } from "./helpers";

const db = testDb();
const mx = (y: number, m: number, d: number, hh: number, mm = 0) =>
  zonedTimeToUtc(y, m, d, hh, mm, "America/Mexico_City");

beforeEach(async () => {
  await resetDb(db);
  await db.user.create({
    data: { username: "ana", displayName: "Ana", passwordHash: await hashPassword("secreta-1"), role: "CYCLE_COUNTER" },
  });
});
afterAll(() => db.$disconnect());

describe("passwords", () => {
  it("hash/verify round-trip and reject wrong password", async () => {
    const h = await hashPassword("abc");
    expect(h).not.toContain("abc");
    expect(await verifyPassword("abc", h)).toBe(true);
    expect(await verifyPassword("abd", h)).toBe(false);
  });
});

describe("shift sessions (BR-01)", () => {
  it("session started Monday 09:00 lives until 15:30 and dies at shift change", async () => {
    const r = await login(db, { username: "ANA", password: "secreta-1" }, mx(2026, 9, 28, 9));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user.expiresAt).toEqual(mx(2026, 9, 28, 15, 30));
    expect(await validateSession(db, r.token, mx(2026, 9, 28, 15, 29))).not.toBeNull();
    expect(await validateSession(db, r.token, mx(2026, 9, 28, 15, 30))).toBeNull();
  });

  it("stores only a hash of the token", async () => {
    const r = await login(db, { username: "ana", password: "secreta-1" }, mx(2026, 9, 28, 9));
    if (!r.ok) throw new Error();
    const s = await db.session.findFirstOrThrow();
    expect(s.tokenHash).not.toContain(r.token);
  });

  it("logout revokes immediately and is audited", async () => {
    const now = mx(2026, 9, 28, 9);
    const r = await login(db, { username: "ana", password: "secreta-1" }, now);
    if (!r.ok) throw new Error();
    await logout(db, r.token, now);
    expect(await validateSession(db, r.token, now)).toBeNull();
    expect(await db.auditLog.count({ where: { action: { in: ["LOGIN", "LOGOUT"] } } })).toBe(2);
  });

  it("wrong password fails, is audited, and locks after 5 attempts", async () => {
    const now = mx(2026, 9, 28, 9);
    for (let i = 0; i < 5; i++) {
      expect(await login(db, { username: "ana", password: "x" }, now)).toEqual({ ok: false, reason: "INVALID" });
    }
    expect(await login(db, { username: "ana", password: "secreta-1" }, now)).toEqual({ ok: false, reason: "LOCKED" });
    expect(await db.auditLog.count({ where: { action: "LOGIN_FAILED" } })).toBe(5);
  });

  it("deactivated user loses the session", async () => {
    const now = mx(2026, 9, 29, 9);
    const r = await login(db, { username: "ana", password: "secreta-1" }, now);
    if (!r.ok) throw new Error();
    await db.user.update({ where: { username: "ana" }, data: { active: false } });
    expect(await validateSession(db, r.token, now)).toBeNull();
  });
});
