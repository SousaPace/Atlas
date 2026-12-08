import { createHmac, randomBytes } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Role } from "@/domain/states";
import { sessionExpiry } from "@/domain/shifts";
import { getShiftHistory } from "../config/shift-schedule";
import { DUMMY_HASH, verifyPassword } from "./password";

export const SESSION_COOKIE = "traza_session";

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set (>= 32 chars)");
  return s;
}

/** Only an HMAC of the token is stored: a DB leak does not yield usable session cookies. */
export function hashToken(token: string): string {
  return createHmac("sha256", secret()).update(token).digest("hex");
}

export type SessionUser = {
  sessionId: string;
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  expiresAt: Date;
};

/**
 * Brute-force brake: MAX_FAILURES consecutive failures, each less than LOCK_MS after the previous
 * one, lock the account until LOCK_MS after the last failure. Read back from audit_log (not kept
 * in memory), so the lock survives restarts and holds across app processes. Attempts made
 * while locked are LOGIN_BLOCKED and do not extend the lock.
 */
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;

async function lockedUntil(db: PrismaClient, key: string, now: Date): Promise<Date | null> {
  const recent = await db.auditLog.findMany({
    where: {
      entityType: "user",
      entityId: key,
      action: { in: ["LOGIN_FAILED", "LOGIN_SUCCESS"] },
      createdAt: { lte: now },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_FAILURES,
    select: { action: true, createdAt: true },
  });
  if (recent.length < MAX_FAILURES || recent.some((r) => r.action !== "LOGIN_FAILED")) return null;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i - 1].createdAt.getTime() - recent[i].createdAt.getTime() >= LOCK_MS) return null;
  }
  const until = new Date(recent[0].createdAt.getTime() + LOCK_MS);
  return until > now ? until : null;
}

export type LoginResult =
  { ok: true; token: string; user: SessionUser } | { ok: false; reason: "INVALID" | "LOCKED" };

export async function login(
  db: PrismaClient,
  input: { username: string; password: string; userAgent?: string | null; ip?: string | null },
  now = new Date(),
): Promise<LoginResult> {
  // Attempted identifier is truncated; the password is NEVER logged.
  const username = input.username.trim().toLowerCase().slice(0, 60);
  const tech = { ip: input.ip ?? null, userAgent: input.userAgent?.slice(0, 200) ?? null };
  const user = await db.user.findUnique({ where: { username } });
  const key = user?.id ?? username; // audit_log.entity_id of this account's attempts
  const until = await lockedUntil(db, key, now);
  if (until) {
    await db.auditLog.create({
      data: {
        actorId: user?.id ?? null,
        action: "LOGIN_BLOCKED",
        entityType: "user",
        entityId: key,
        metadata: { username, ...tech, lockedUntil: until.toISOString() },
        createdAt: now,
      },
    });
    return { ok: false, reason: "LOCKED" };
  }

  const valid = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.active || !valid) {
    await db.auditLog.create({
      data: {
        actorId: user?.id ?? null,
        action: "LOGIN_FAILED",
        entityType: "user",
        entityId: user?.id ?? username,
        metadata: {
          username,
          ...tech,
          reason: !user ? "UNKNOWN_USER" : !user.active ? "INACTIVE_USER" : "BAD_PASSWORD",
        },
        createdAt: now,
      },
    });
    return { ok: false, reason: "INVALID" };
  }
  // BR-01: the session ends at the end of the current shift (or next shift boundary).
  // BR-01/BR-41: the session ends with the shift of the schedule in force now.
  const expiresAt = sessionExpiry(now, await getShiftHistory(db));
  const token = randomBytes(32).toString("base64url");
  const session = await db.session.create({
    data: {
      tokenHash: hashToken(token),
      userId: user.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      userAgent: input.userAgent?.slice(0, 300) ?? null,
      ip: input.ip ?? null,
    },
  });
  await db.auditLog.create({
    data: {
      actorId: user.id,
      action: "LOGIN_SUCCESS",
      entityType: "user",
      entityId: user.id,
      metadata: { username, sessionId: session.id, expiresAt: expiresAt.toISOString(), ...tech },
      createdAt: now,
    },
  });
  return {
    ok: true,
    token,
    user: {
      sessionId: session.id,
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      expiresAt,
    },
  };
}

/** Returns the user of a valid session, or null (expired at shift change, revoked, inactive user). */
export async function validateSession(
  db: PrismaClient,
  token: string | undefined,
  now = new Date(),
): Promise<SessionUser | null> {
  if (!token || token.length > 200) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });
  if (!session || session.revokedAt || session.expiresAt <= now || !session.user.active)
    return null;
  if (now.getTime() - session.lastSeenAt.getTime() > 5 * 60_000) {
    await db.session.update({ where: { id: session.id }, data: { lastSeenAt: now } });
  }
  return {
    sessionId: session.id,
    userId: session.userId,
    username: session.user.username,
    displayName: session.user.displayName,
    role: session.user.role,
    expiresAt: session.expiresAt,
  };
}

export async function logout(db: PrismaClient, token: string | undefined, now = new Date()) {
  if (!token) return;
  const session = await db.session.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!session || session.revokedAt) return;
  await db.session.update({ where: { id: session.id }, data: { revokedAt: now } });
  await db.auditLog.create({
    data: {
      actorId: session.userId,
      action: "LOGOUT",
      entityType: "user",
      entityId: session.userId,
      metadata: { sessionId: session.id },
    },
  });
}
