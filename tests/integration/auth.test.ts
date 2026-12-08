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
    data: {
      username: "ana",
      displayName: "Ana",
      passwordHash: await hashPassword("secreta-1"),
      role: "CYCLE_COUNTER",
    },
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
    expect(
      await db.auditLog.count({ where: { action: { in: ["LOGIN_SUCCESS", "LOGOUT"] } } }),
    ).toBe(2);
  });

  it("audits LOGIN_FAILED, then LOGIN_BLOCKED while locked; never stores the password", async () => {
    const now = mx(2026, 9, 28, 9);
    for (let i = 0; i < 5; i++) {
      expect(
        await login(
          db,
          { username: "ana", password: "x-secret-typo", ip: "10.0.0.7", userAgent: "Android" },
          now,
        ),
      ).toEqual({ ok: false, reason: "INVALID" });
    }
    expect(await login(db, { username: "ana", password: "secreta-1" }, now)).toEqual({
      ok: false,
      reason: "LOCKED",
    });
    expect(await login(db, { username: "ana", password: "secreta-1" }, now)).toEqual({
      ok: false,
      reason: "LOCKED",
    });
    expect(await db.auditLog.count({ where: { action: "LOGIN_FAILED" } })).toBe(5);
    const blocked = await db.auditLog.findMany({ where: { action: "LOGIN_BLOCKED" } });
    expect(blocked).toHaveLength(2);
    expect(blocked[0].metadata).toMatchObject({ username: "ana" });
    const failed = await db.auditLog.findFirstOrThrow({ where: { action: "LOGIN_FAILED" } });
    expect(failed.metadata).toMatchObject({
      username: "ana",
      ip: "10.0.0.7",
      userAgent: "Android",
      reason: "BAD_PASSWORD",
    });
    const all = JSON.stringify(
      (await db.auditLog.findMany()).map((r) => [r.metadata, r.before, r.after]),
    );
    expect(all).not.toContain("x-secret-typo");
    expect(all).not.toContain("secreta-1");
  });

  it("the lock lives in the database: it holds for another app process and ends 5 min after the last failure", async () => {
    const t = (min: number) => new Date(mx(2026, 9, 28, 9).getTime() + min * 60_000);
    const ana = await db.user.findUniqueOrThrow({ where: { username: "ana" } });
    // Failures recorded by ANOTHER process (or before a restart): only audit_log knows them.
    await db.auditLog.createMany({
      data: [0, 1, 2, 3, 4].map((m) => ({
        actorId: ana.id,
        action: "LOGIN_FAILED",
        entityType: "user",
        entityId: ana.id,
        createdAt: t(m),
      })),
    });
    const ok = { username: "ana", password: "secreta-1" };
    expect(await login(db, ok, t(8.9))).toEqual({ ok: false, reason: "LOCKED" });
    expect((await login(db, ok, t(9))).ok).toBe(true); // 5 min after the last failure
    // A success resets the count: four new failures do not lock.
    for (let i = 0; i < 4; i++) await login(db, { ...ok, password: "mal" }, t(10));
    expect((await login(db, ok, t(10))).ok).toBe(true);
  });

  it("failures spread more than 5 min apart never lock", async () => {
    const t = (min: number) => new Date(mx(2026, 9, 28, 9).getTime() + min * 60_000);
    for (const m of [0, 6, 12, 18, 24]) await login(db, { username: "ana", password: "x" }, t(m));
    expect((await login(db, { username: "ana", password: "secreta-1" }, t(25))).ok).toBe(true);
  });

  it("unknown usernames are audited as failed attempts too", async () => {
    await login(db, { username: "nadie", password: "x" }, mx(2026, 9, 28, 9));
    const row = await db.auditLog.findFirstOrThrow({ where: { action: "LOGIN_FAILED" } });
    expect(row).toMatchObject({ actorId: null, entityId: "nadie" });
    expect(row.metadata).toMatchObject({ reason: "UNKNOWN_USER" });
  });

  it("deactivated user loses the session", async () => {
    const now = mx(2026, 9, 29, 9);
    const r = await login(db, { username: "ana", password: "secreta-1" }, now);
    if (!r.ok) throw new Error();
    await db.user.update({ where: { username: "ana" }, data: { active: false } });
    expect(await validateSession(db, r.token, now)).toBeNull();
  });
});
